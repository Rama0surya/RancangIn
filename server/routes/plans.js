// Rute workspace dan plan: CRUD, eksekusi tahap (SSE), dokumen, ekspor, berbagi.

import { json, buffer, readJson, badRequest, notFound } from '../lib/http.js';
import { openSse } from '../lib/sse.js';
import { zipFiles } from '../lib/zip.js';
import { requireUser } from '../auth.js';
import {
  workspacesOf,
  createWorkspace,
  assertWorkspace,
  workspaceMembers,
  setPrinciples,
  defaultWorkspace,
  createPlan,
  planFor,
  planBySlug,
  plansIn,
  deletePlan,
  setShare,
  publicPlan,
  featuresOf,
  tasksOf,
  subfeaturesForPlan,
  syncStatusDoc,
  syncDerivedDocs
} from '../store.js';
import {
  STAGE_META,
  STAGE_BY_ID,
  setLock,
  stageStates,
  chatHistory,
  proposeChange
} from '../pipeline/stages.js';
import { changesOf, openChange, createChange, closeChange, staleStages } from '../pipeline/change-store.js';
import { impactSummary } from '../pipeline/change.js';
import { startJob, stopJob, getJob, snapshotOf, publicJob, runningJobFor } from '../pipeline/jobs.js';
import { subscribe } from '../lib/bus.js';
import {
  readDoc,
  writeDoc,
  isAllowedFile,
  listDocs,
  listVersions,
  readVersion,
  restoreVersion,
  tandaiBasiSetelahSunting,
  ALLOWED_FILES
} from '../pipeline/documents.js';
import { parseFindings, openDecisions } from '../pipeline/status.js';
import { normalizePrefs } from '../llm/router.js';
import { normalizeScan, repoSummary } from '../pipeline/repo.js';
import { run, nowIso } from '../db.js';

export function register(router) {
  /* ------------------------------------------------------------ workspace */

  router.get('/api/workspaces', (req, res) => {
    const user = requireUser(req);
    json(res, 200, { workspaces: workspacesOf(user.id) });
  });

  router.post('/api/workspaces', async (req, res) => {
    const user = requireUser(req);
    const { name } = await readJson(req);
    json(res, 201, { workspace: createWorkspace(user.id, name) });
  });

  /**
   * Prinsip workspace: aturan yang mengikat seluruh plan di dalamnya.
   *
   * Berbeda dari tab Konteks yang berlaku per plan, ini masuk sebagai batasan ke
   * setiap tahap di setiap plan — dan tahap Audit ikut memeriksa kepatuhannya.
   */
  router.patch('/api/workspaces/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const { principles } = await readJson(req);
    if (principles === undefined) throw badRequest('Tidak ada yang diubah');
    const teks = setPrinciples(user, params.id, principles);
    json(res, 200, { workspace: { id: params.id, principles: teks } });
  });

  router.get('/api/workspaces/:id/members', (req, res, { params }) => {
    const user = requireUser(req);
    assertWorkspace(user, params.id);
    json(res, 200, { members: workspaceMembers(params.id) });
  });

  /* ----------------------------------------------------------------- plan */

  router.get('/api/plans', (req, res, { url }) => {
    const user = requireUser(req);
    const wsId = url.searchParams.get('workspaceId');
    const ws = wsId ? assertWorkspace(user, wsId) : defaultWorkspace(user.id);
    json(res, 200, {
      workspace: { id: ws.id, name: ws.name, slug: ws.slug, principles: ws.principles || '' },
      plans: plansIn(ws.id).map((p) => ({
        id: p.id,
        name: p.name,
        idea: p.idea,
        updatedAt: p.updated_at,
        createdAt: p.created_at,
        shareSlug: p.share_slug,
        lockedStages: p.locked_count,
        totalStages: STAGE_META.length,
        taskCount: p.task_count,
        taskDone: p.task_done
      }))
    });
  });

  router.post('/api/plans', async (req, res) => {
    const user = requireUser(req);
    const { name, idea, workspaceId, interviewMode, stackNote } = await readJson(req);
    const plan = createPlan({ user, workspaceId, name, idea, interviewMode, stackNote });
    json(res, 201, { plan: publicPlan(plan) });
  });

  router.get('/api/plans/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    // Murah dan aman dipanggil sesering ini: writeDoc menolak menulis kalau isinya
    // sama persis, jadi ia tidak menambah versi dan tidak menyentuh disk.
    syncDerivedDocs(plan.id);
    json(res, 200, {
      plan: publicPlan(plan),
      stageMeta: STAGE_META,
      interrogation: chatHistory(plan.id, 'interrogate'),
      // Halaman yang baru dimuat perlu tahu ada tahap yang masih berjalan, supaya
      // ia menyambung ke sana alih-alih menampilkan tombol "Jalankan tahap ini".
      running: runningJobFor(plan.id)
    });
  });

  router.patch('/api/plans/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { name, idea, modelOverrides } = await readJson(req);
    run(
      'UPDATE plans SET name = COALESCE(?, name), idea = COALESCE(?, idea), updated_at = ? WHERE id = ?',
      name?.trim() || null,
      idea?.trim() || null,
      nowIso(),
      plan.id
    );

    // Pilihan model khusus plan ini. Mengirim {"draft": null} berarti "kembali
    // ikut setelan global", jadi field ini selalu ditulis utuh, bukan digabung.
    if (modelOverrides !== undefined) {
      const clean = normalizePrefs(modelOverrides);
      for (const [tier, want] of Object.entries(modelOverrides || {})) {
        if (want && !clean[tier]) throw badRequest(`Nama model untuk tier "${tier}" tidak valid`);
      }
      run('UPDATE plans SET model_overrides = ? WHERE id = ?', JSON.stringify(clean), plan.id);
    }

    json(res, 200, { plan: publicPlan(planFor(user, plan.id)) });
  });

  router.del('/api/plans/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    deletePlan(plan.id);
    json(res, 200, { ok: true });
  });

  /* ---------------------------------------------------------- jalankan tahap */

  // Menjalankan tahap dan MENGINTIP tahap yang berjalan kini dua hal terpisah.
  //
  // Dulu keduanya satu: /run adalah aliran SSE, dan pekerjaannya dibatalkan begitu
  // aliran itu tutup. Akibatnya pindah tab di dalam aplikasi — yang meng-unmount
  // StagesView dan menutup fetch-nya — membunuh generate di tengah jalan. Sekarang
  // /run cuma menyalakan pekerjaan lalu membalas seketika, dan /run-stream adalah
  // jendela yang boleh dibuka-tutup sesuka hati tanpa menyentuh pekerjaannya.

  /** Nyalakan sebuah tahap. Membalas JSON seketika, bukan aliran. */
  router.post('/api/plans/:id/run', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { stage, mode, message } = await readJson(req);

    if (!STAGE_BY_ID[stage]) throw badRequest('Tahap tidak dikenal');

    const job = startJob({
      plan,
      stageId: stage,
      mode: mode || 'run',
      message: message || '',
      userId: user.id
    });

    json(res, 202, { job: publicJob(job) });
  });

  /**
   * Ikuti tahap yang sedang berjalan.
   *
   * Potret dikirim lebih dulu supaya tab yang baru menyambung langsung melihat
   * teks yang sudah terkumpul, bukan mulai dari layar kosong. Menutup koneksi ini
   * HANYA berhenti berlangganan — pekerjaannya jalan terus.
   */
  router.get('/api/plans/:id/run-stream', (req, res, { params, url }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const stage = url.searchParams.get('stage') || '';
    if (!STAGE_BY_ID[stage]) throw badRequest('Tahap tidak dikenal');

    const sse = openSse(req, res);
    const job = getJob(plan.id, stage);

    sse.emit('snapshot', snapshotOf(job));

    // Tidak ada yang berjalan dan tidak ada sisa hasil: tutup, jangan biarkan
    // peramban menahan koneksi yang tidak akan pernah mengirim apa-apa.
    if (!job) return sse.close();

    const off = subscribe(plan.id, ({ event, payload }) => {
      if (event === 'stage.event') {
        if (payload.stage !== stage) return;
        if (!sse.emit(payload.event, payload.data)) off();
        return;
      }
      if (event === 'stage.finished' && payload.stage === stage) {
        sse.emit('finished', payload);
        off();
        sse.close();
      }
    });

    sse.signal.addEventListener('abort', off, { once: true });

    // Job yang sudah selesai sebelum koneksi ini dibuka tidak akan menerbitkan
    // event lagi; potret di atas sudah memuat hasilnya, jadi cukup ditutup.
    if (job.status !== 'running') {
      off();
      sse.close();
    }
  });

  /** Hentikan tahap yang sedang berjalan. Satu-satunya cara membatalkan. */
  router.post('/api/plans/:id/stop', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { stage } = await readJson(req);
    if (!STAGE_BY_ID[stage]) throw badRequest('Tahap tidak dikenal');

    json(res, 200, { job: stopJob(plan.id, stage) });
  });

  router.post('/api/plans/:id/lock', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { stage, locked } = await readJson(req);
    setLock(plan.id, stage, Boolean(locked));
    syncDerivedDocs(plan.id);
    json(res, 200, { stages: stageStates(plan.id) });
  });

  /**
   * Temuan audit dalam bentuk daftar, bukan markdown 10 KB.
   *
   * Gerbang kunci sudah lama MENGHITUNG temuan [BLOCKER], tapi tidak ada satu pun
   * tempat di antarmuka yang MENAMPILKANNYA. Akibatnya pengguna yang kena gerbang
   * cuma menerima satu kalimat galat, lalu harus membuka dokumen audit, membaca
   * seluruhnya, dan menyusun sendiri perbaikannya di tab Chat. Di situlah alur
   * perencanaan ini paling sering berhenti.
   */
  router.get('/api/plans/:id/findings', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);

    const findings = parseFindings(readDoc(plan.id, 'docs/04-audit.md'));

    // Keputusan yang menggantung dikirim UTUH, bukan cuma dihitung.
    //
    // Uji nyata menunjukkan kenapa: dari lima temuan BLOCKER yang dicoba dibereskan
    // lewat chat, nol menghasilkan tambalan — model dengan benar menolak dan
    // menjawab "ini menuntut keputusanmu, dan itu keputusan yang sama yang
    // kutanyakan dua putaran lalu". Yang kurang bukan kepintaran model, melainkan
    // satu tempat bagi manusia untuk menjawabnya sekali.
    const keputusan = openDecisions(
      readDoc(plan.id, 'docs/02-prd.md') + '\n' + readDoc(plan.id, 'docs/01-stack.md')
    ).filter((k) => k.mendesak);

    json(res, 200, {
      findings,
      blockers: findings.filter((f) => f.severity === 'BLOCKER').length,
      keputusan: keputusan.slice(0, 25),
      keputusanTotal: keputusan.length
    });
  });

  /* ------------------------------------------------------------- dokumen */

  router.get('/api/plans/:id/doc', (req, res, { params, url }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const path = url.searchParams.get('path') || '';
    if (!isAllowedFile(path)) throw badRequest('File tidak dikenal');
    json(res, 200, { path, content: readDoc(plan.id, path) });
  });

  router.put('/api/plans/:id/doc', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { path, content } = await readJson(req);
    if (!isAllowedFile(path)) throw badRequest('File tidak dikenal');
    writeDoc(plan.id, path, String(content ?? ''), { source: 'manual' });
    // Sunting tangan mengubah masukan tahap-tahap sesudahnya. Bagiannya tidak
    // disebut karena satu kotak teks bisa menyentuh bagian mana pun di dalamnya.
    const basi = tandaiBasiSetelahSunting(plan.id, path);
    run('UPDATE plans SET updated_at = ? WHERE id = ?', nowIso(), plan.id);
    json(res, 200, { ok: true, docs: listDocs(plan.id), stale: basi, stages: stageStates(plan.id) });
  });

  /* ------------------------------------------------ perubahan bertahap */

  router.get('/api/plans/:id/changes', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    json(res, 200, {
      changes: changesOf(plan.id),
      open: openChange(plan.id),
      stale: staleStages(plan.id)
    });
  });

  /**
   * Ajukan sebuah perubahan.
   *
   * Model menentukan dari tahap mana perubahannya dikerjakan; kode menghitung
   * tahap mana yang jadi basi karenanya. Tahap terdampak DITANDAI, bukan dibuka
   * kuncinya — dokumennya tetap terbaca dan kemajuannya tetap terlihat.
   */
  router.post('/api/plans/:id/changes', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { request } = await readJson(req);

    const teks = String(request || '').trim();
    if (teks.length < 10) throw badRequest('Jelaskan perubahannya, satu kalimat pun cukup');

    // Satu perubahan pada satu waktu. Dua perubahan yang berjalan bersamaan
    // membuat penanda basi tidak bisa dilacak balik ke penyebabnya, dan
    // pertanyaan "kenapa tahap ini ditandai" jadi tidak terjawab.
    if (openChange(plan.id)) {
      throw badRequest('Masih ada perubahan yang sedang dikerjakan. Selesaikan atau batalkan dulu.');
    }

    const usul = await proposeChange({ plan, request: teks, userId: user.id });
    if (!usul.entry.length) {
      throw badRequest(
        usul.reason ||
          'Belum jelas tahap mana yang harus diubah. Sebutkan lebih spesifik apa yang mau ditambah, diubah, atau dibuang.'
      );
    }

    const judul = Object.fromEntries(STAGE_META.map((s) => [s.id, s.title]));
    const change = createChange(plan.id, { ...usul, request: teks });

    json(res, 201, {
      change,
      summary: impactSummary(usul.entry, judul),
      stages: stageStates(plan.id)
    });
  });

  /** Batalkan perubahan: dokumen diterima apa adanya, seluruh penanda basi hilang. */
  router.post('/api/plans/:id/changes/:changeId/cancel', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const change = openChange(plan.id);
    if (!change || change.id !== params.changeId) throw notFound('Perubahan tidak ditemukan atau sudah selesai');

    closeChange(plan.id, change.id, 'cancelled');
    json(res, 200, { ok: true, stages: stageStates(plan.id) });
  });

  /* --------------------------------------------------- pindaian repo */

  /**
   * Terima ringkasan repo dari `rancang scan`.
   *
   * Yang dikirim CLI bukan isi kode, melainkan bentuknya: daftar berkas, manifest,
   * README, dan keterangan git. Menaruh isi kode di sini akan meledakkan prompt
   * setiap tahap tanpa menambah keputusan yang bisa diambil.
   */
  router.put('/api/plans/:id/repo', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const body = await readJson(req);

    const scan = normalizeScan(body?.scan ?? body);
    if (!scan.files.length) throw badRequest('Pindaian tidak berisi satu berkas pun');

    run('UPDATE plans SET repo_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(scan), nowIso(), plan.id);
    json(res, 200, { repo: repoSummary(scan) });
  });

  /** Lepaskan plan dari repo — kembali diperlakukan sebagai proyek baru. */
  router.del('/api/plans/:id/repo', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    run("UPDATE plans SET repo_json = '', updated_at = ? WHERE id = ?", nowIso(), plan.id);
    json(res, 200, { repo: null });
  });

  /* ------------------------------------------------- riwayat dokumen */

  router.get('/api/plans/:id/doc/versions', (req, res, { params, url }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const path = url.searchParams.get('path') || '';
    if (!isAllowedFile(path)) throw badRequest('File tidak dikenal');
    json(res, 200, { path, versions: listVersions(plan.id, path) });
  });

  router.get('/api/plans/:id/doc/versions/:versionId', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const versi = readVersion(plan.id, params.versionId);
    if (!versi) throw notFound('Versi tidak ditemukan');
    json(res, 200, { version: versi });
  });

  /**
   * Kembalikan dokumen ke isi sebuah versi.
   *
   * Tidak menghapus apa pun — keadaan sekarang sudah jadi versi tersendiri saat ia
   * ditulis, dan pemulihan ini menambah versi baru lagi. Jadi memulihkan versi yang
   * keliru pun masih bisa dibatalkan dengan memulihkan sekali lagi.
   */
  router.post('/api/plans/:id/doc/restore', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { versionId } = await readJson(req);
    const versi = restoreVersion(plan.id, versionId);
    if (!versi) throw notFound('Versi tidak ditemukan');
    run('UPDATE plans SET updated_at = ? WHERE id = ?', nowIso(), plan.id);
    json(res, 200, { ok: true, path: versi.path, docs: listDocs(plan.id) });
  });

  router.get('/api/plans/:id/export', (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);

    // Disegarkan tepat sebelum diarsipkan. Laporan kesiapan yang usang lebih
    // berbahaya daripada tidak ada: ia meyakinkan pembacanya pada keadaan lama.
    syncDerivedDocs(plan.id);

    const entries = [];
    for (const path of ALLOWED_FILES) {
      const content = readDoc(plan.id, path);
      if (content.trim()) entries.push({ name: path, data: Buffer.from(content, 'utf8') });
    }
    if (!entries.length) throw badRequest('Belum ada dokumen untuk diunduh');

    const safeName = plan.name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'plan';
    buffer(res, 200, zipFiles(entries), {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${safeName}-docs.zip"`
    });
  });

  /* --------------------------------------------------------------- berbagi */

  router.post('/api/plans/:id/share', async (req, res, { params }) => {
    const user = requireUser(req);
    const plan = planFor(user, params.id);
    const { enabled } = await readJson(req);
    json(res, 200, { shareSlug: setShare(plan.id, enabled !== false) });
  });

  // Terbuka tanpa login: hanya baca, dan hanya kalau pemilik menyalakan berbagi.
  router.get('/api/share/:slug', (req, res, { params }) => {
    const plan = planBySlug(params.slug);
    if (!plan) throw notFound('Tautan berbagi tidak berlaku');

    const docs = {};
    for (const path of ALLOWED_FILES) {
      const content = readDoc(plan.id, path);
      if (content.trim()) docs[path] = content;
    }

    json(res, 200, {
      plan: {
        name: plan.name,
        idea: plan.idea,
        updatedAt: plan.updated_at,
        stages: stageStates(plan.id)
      },
      docs,
      features: featuresOf(plan.id),
      subfeatures: subfeaturesForPlan(plan.id),
      tasks: tasksOf(plan.id),
      stageMeta: STAGE_META
    });
  });
}
