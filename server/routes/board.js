// Rute Fitur -> Sub-fitur -> Task. Bentuk path mengikuti aplikasi rujukan
// (/api/plan/features/..., /api/plan/tasks/...) supaya CLI dan frontend seragam.

import { json, readJson, badRequest, notFound, conflict } from '../lib/http.js';
import { openSse } from '../lib/sse.js';
import { get } from '../db.js';
import { requireUser } from '../auth.js';
import { publish, subscribe } from '../lib/bus.js';
import {
  planFor,
  featuresOf,
  featureById,
  insertFeature,
  replaceFeatures,
  updateFeature,
  deleteFeature,
  subfeaturesForPlan,
  subfeaturesOf,
  subfeatureById,
  replaceSubfeatures,
  createSubfeature,
  updateSubfeature,
  deleteSubfeature,
  assignTaskSubfeature,
  tasksOf,
  tasksOfFeature,
  taskById,
  taskByCode,
  insertTask,
  replaceTasks,
  progressAtRisk,
  updateTask,
  deleteTask,
  taskEvents,
  taskCounts,
  isTaskStatus,
  syncProgressDoc,
  syncBreakdownDoc,
  touchPlan
} from '../store.js';
import { readDoc } from '../pipeline/documents.js';
import { completeTier } from '../llm/router.js';
import { extractJson } from '../llm/json.js';
import { JENIS, buildSuggestPrompt, normalizeSuggestion, ringkasPerubahan } from '../pipeline/suggest.js';
import { parseFeatures, parseTasks, matchTasksToFeatures, generateSubfeatures, generateTasksForFeature } from '../pipeline/decompose.js';
import { normalizeGraph, readyTasks } from '../pipeline/graph.js';
import { roadmapRingkas } from '../pipeline/roadmap.js';
import { run, nowIso } from '../db.js';

/** Ambil plan dari id fitur, sekalian memeriksa hak akses. */
function viaFeature(user, featureId) {
  const row = get('SELECT plan_id FROM features WHERE id = ?', featureId);
  if (!row) throw notFound('Fitur tidak ditemukan');
  const plan = planFor(user, row.plan_id);
  return { plan, feature: featureById(plan.id, featureId) };
}

function viaTask(user, taskId) {
  const row = get('SELECT plan_id FROM tasks WHERE id = ?', taskId);
  if (!row) throw notFound('Task tidak ditemukan');
  const plan = planFor(user, row.plan_id);
  return { plan, task: taskById(plan.id, taskId) };
}

/**
 * Dependensi yang belum selesai saat sebuah task hendak ditandai maju.
 *
 * Mengembalikan daftar, bukan melempar. Dependensi adalah urutan yang DISARANKAN
 * dokumen, bukan hukum: kadang orang memang tahu lebih baik, dan memblokirnya
 * berarti memaksa mereka berbohong pada papan sendiri supaya bisa lanjut. Yang
 * salah adalah diam — sebelumnya papan Kanban, PATCH, bulk-status, dan CLI
 * semuanya menerima `done` tanpa sepatah kata pun, jadi satu-satunya gunanya
 * dependensi tinggal label kecil di kartu.
 */
function dependensiBelumSelesai(planId, task, status) {
  if (status !== 'done' && status !== 'doing') return [];
  const semua = tasksOf(planId);
  const map = new Map(semua.map((t) => [t.code, t.status]));
  return (task.deps || []).filter((d) => map.has(d) && map.get(d) !== 'done');
}

const planFromQuery = (user, url) => {
  const id = url.searchParams.get('planId');
  if (!id) throw badRequest('planId wajib diisi');
  return planFor(user, id);
};

export function register(router) {
  /* ---------------------------------------------------------------- fitur */

  router.get('/api/plan/features/list', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFromQuery(user, url);
    json(res, 200, { features: featuresOf(plan.id), subfeatures: subfeaturesForPlan(plan.id) });
  });

  /**
   * Fitur diurai dari bagian Fitur di PRD, bukan dibuat ulang oleh model.
   * Tahap 4 sudah menuliskannya dalam bentuk yang ketat, jadi ini gratis dan
   * hasilnya persis sama dengan yang dibaca pengguna di PRD.
   */
  router.post('/api/plan/features/generate', async (req, res) => {
    const user = requireUser(req);
    const { planId } = await readJson(req);
    const plan = planFor(user, planId);

    const parsed = parseFeatures(readDoc(plan.id, 'docs/02-prd.md'));
    if (!parsed.length) {
      throw badRequest('Bagian Fitur di PRD belum ada. Jalankan tahap 4 (Fitur) dulu.');
    }

    const features = replaceFeatures(plan.id, parsed);
    touchPlan(plan.id);
    publish(plan.id, 'features.replaced', { count: features.length });
    json(res, 200, { features, source: 'prd' });
  });

  router.post('/api/plan/features/create', async (req, res) => {
    const user = requireUser(req);
    const { planId, title, summary, priority } = await readJson(req);
    const plan = planFor(user, planId);
    if (!String(title || '').trim()) throw badRequest('Judul fitur masih kosong');

    const feature = insertFeature(plan.id, { title, summary, priority });
    syncBreakdownDoc(plan.id);
    publish(plan.id, 'features.changed', { id: feature.id });
    json(res, 201, { feature });
  });

  router.patch('/api/plan/features/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaFeature(user, params.id);
    const patch = await readJson(req);
    const feature = updateFeature(plan.id, params.id, patch);
    publish(plan.id, 'features.changed', { id: params.id });
    json(res, 200, { feature });
  });

  router.del('/api/plan/features/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaFeature(user, params.id);
    deleteFeature(plan.id, params.id);
    publish(plan.id, 'features.changed', { id: params.id, deleted: true });
    json(res, 200, { ok: true, features: featuresOf(plan.id) });
  });

  /* ------------------------------------------------------------ sub-fitur */

  router.get('/api/plan/subfeatures/list', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFromQuery(user, url);
    json(res, 200, { subfeatures: subfeaturesForPlan(plan.id) });
  });

  // Satu-satunya bagian dekomposisi yang memanggil model: sub-fitur tidak ada
  // di dokumen mana pun, jadi harus disusun. Memakai tier "fast".
  router.post('/api/plan/subfeatures/generate', async (req, res) => {
    const user = requireUser(req);
    const { featureId } = await readJson(req);
    const { plan, feature } = viaFeature(user, featureId);
    if (!feature) throw notFound('Fitur tidak ditemukan');

    const { items, model } = await generateSubfeatures({
      plan,
      feature,
      tasks: tasksOfFeature(feature.id),
      userId: user.id
    });
    if (!items.length) throw badRequest('Model tidak menghasilkan sub-fitur yang bisa dipakai');

    const subfeatures = replaceSubfeatures(feature.id, items);
    publish(plan.id, 'subfeatures.changed', { featureId: feature.id });
    json(res, 200, { subfeatures, model });
  });

  /**
   * Pecah SELURUH fitur sekaligus.
   *
   * Dijalankan setelah tahap Task supaya sub-fitur bisa langsung dikaitkan ke task
   * yang sudah ada — itulah yang membuat roadmap menyambung, bukan sekadar gambar.
   *
   * Memakai SSE karena tujuh fitur berarti tujuh panggilan berurutan: tanpa
   * kemajuan yang terlihat, ini cuma tombol yang menggantung dua menit. Satu
   * panggilan sub-fitur terukur murah — sekitar 7.000 token prompt.
   */
  router.post('/api/plan/subfeatures/generate-all', async (req, res) => {
    const user = requireUser(req);
    const { planId } = await readJson(req);
    const plan = planFor(user, planId);

    const daftar = featuresOf(plan.id);
    const sse = openSse(req, res);

    try {
      if (!daftar.length) {
        sse.emit('error', { message: 'Belum ada fitur untuk dipecah. Jalankan tahap Fitur dulu.' });
        return;
      }

      sse.emit('start', { total: daftar.length });

      let berhasil = 0;
      for (const [i, feature] of daftar.entries()) {
        if (sse.closed) break;
        sse.emit('progress', { index: i + 1, total: daftar.length, feature: feature.title });

        try {
          const { items } = await generateSubfeatures({
            plan,
            feature,
            tasks: tasksOfFeature(feature.id),
            signal: sse.signal,
            userId: user.id
          });
          if (items.length) {
            replaceSubfeatures(feature.id, items);
            berhasil++;
            sse.emit('feature', { featureId: feature.id, count: items.length });
          } else {
            sse.emit('skip', { feature: feature.title, reason: 'model tidak menghasilkan sub-fitur' });
          }
        } catch (err) {
          // Satu fitur yang gagal tidak boleh menggagalkan enam lainnya.
          sse.emit('skip', { feature: feature.title, reason: String(err.message || '').slice(0, 140) });
        }
      }

      publish(plan.id, 'subfeatures.changed', { all: true });
      sse.emit('done', {
        berhasil,
        total: daftar.length,
        subfeatures: subfeaturesForPlan(plan.id),
        tasks: tasksOf(plan.id)
      });
    } catch (err) {
      if (!sse.closed) sse.emit('error', { message: err.message || 'Pemecahan gagal' });
    } finally {
      sse.close();
    }
  });

  router.post('/api/plan/subfeatures/create', async (req, res) => {
    const user = requireUser(req);
    const { featureId, title, summary } = await readJson(req);
    const { plan, feature } = viaFeature(user, featureId);
    if (!feature) throw notFound('Fitur tidak ditemukan');

    const sub = createSubfeature(feature.id, { title, summary });
    publish(plan.id, 'subfeatures.changed', { featureId: feature.id });
    json(res, 201, { subfeature: sub });
  });

  router.patch('/api/plan/subfeatures/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const patch = await readJson(req);
    const sub = subfeatureById(params.id);
    if (!sub) throw notFound('Sub-fitur tidak ditemukan');
    const { plan } = viaFeature(user, sub.feature_id);

    const hasil = updateSubfeature(params.id, patch);
    publish(plan.id, 'subfeatures.changed', { featureId: sub.feature_id });
    json(res, 200, { subfeature: hasil });
  });

  router.del('/api/plan/subfeatures/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const sub = subfeatureById(params.id);
    if (!sub) throw notFound('Sub-fitur tidak ditemukan');
    const { plan } = viaFeature(user, sub.feature_id);

    deleteSubfeature(params.id);
    publish(plan.id, 'subfeatures.changed', { featureId: sub.feature_id });
    json(res, 200, { ok: true, tasks: tasksOf(plan.id) });
  });

  /** Pindahkan satu task ke sub-fitur lain, atau lepaskan (subfeatureId null). */
  router.post('/api/plan/tasks/:id/subfeature', async (req, res, { params }) => {
    const user = requireUser(req);
    const { subfeatureId } = await readJson(req);
    const { plan, task } = viaTask(user, params.id);
    if (!task) throw notFound('Task tidak ditemukan');

    const hasil = assignTaskSubfeature(plan.id, task.id, subfeatureId || null);
    publish(plan.id, 'subfeatures.changed', { featureId: task.featureId });
    json(res, 200, { task: hasil });
  });

  /* ------------------------------------------------------- saran AI node */

  /**
   * Sarankan perbaikan untuk SATU node roadmap.
   *
   * Yang dikembalikan tidak pernah disimpan di sini. Ia mengisi formulir di layar,
   * pengguna menyuntingnya, lalu pengguna yang menekan simpan lewat rute PATCH yang
   * sudah ada. Pemisahan itu disengaja: saran model yang langsung tertulis ke plan
   * membuat pengguna kehilangan satu-satunya tempat ia bisa menolak.
   *
   * Konteksnya dipangkas ketat — brief, potongan induk, dan judul tetangga. Mengirim
   * PRD 68 KB untuk merapikan satu judul sub-fitur adalah cara termahal mendapat
   * jawaban yang sama.
   */
  router.post('/api/plan/roadmap/suggest', async (req, res) => {
    const user = requireUser(req);
    const { planId, kind, id, mode = 'sederhanakan', instruksi = '' } = await readJson(req);
    const plan = planFor(user, planId);

    if (!JENIS.includes(kind)) throw badRequest(`Jenis node "${kind}" tidak dikenal`);
    if (!id) throw badRequest('Node yang mau dirapikan belum disebut');

    const semuaTask = tasksOf(plan.id);
    let node = null;
    let induk = '';
    let saudara = [];
    let kutipan = '';
    let kodeSendiri = '';

    if (kind === 'feature') {
      const f = featureById(plan.id, id);
      if (!f) throw notFound('Fitur tidak ditemukan');
      node = { title: f.title, summary: f.summary, priority: f.priority };
      induk = plan.name;
      saudara = featuresOf(plan.id).filter((x) => x.id !== f.id).map((x) => x.title);
      kutipan = subfeaturesOf(f.id).map((s) => `- ${s.title}`).join('\n');
    } else if (kind === 'subfeature') {
      const s = subfeatureById(id);
      if (!s) throw notFound('Sub-fitur tidak ditemukan');
      viaFeature(user, s.feature_id);
      const f = featureById(plan.id, s.feature_id);
      node = { title: s.title, summary: s.summary };
      induk = f?.title || '';
      saudara = subfeaturesOf(s.feature_id).filter((x) => x.id !== s.id).map((x) => x.title);
      kutipan = [f?.summary || '', ...semuaTask.filter((t) => t.subfeatureId === s.id).map((t) => `- ${t.code} ${t.title}`)]
        .filter(Boolean)
        .join('\n');
    } else {
      const t = taskById(plan.id, id);
      if (!t) throw notFound('Task tidak ditemukan');
      node = {
        title: t.title,
        description: t.description,
        verify: t.verify,
        files: t.files,
        deps: t.deps,
        read: t.read,
        acceptance: t.acceptance
      };
      kodeSendiri = t.code;
      const f = t.featureId ? featureById(plan.id, t.featureId) : null;
      const s = t.subfeatureId ? subfeatureById(t.subfeatureId) : null;
      induk = [f?.title, s?.title].filter(Boolean).join(' → ');
      saudara = semuaTask.filter((x) => x.featureId === t.featureId && x.id !== t.id).map((x) => `${x.code} ${x.title}`);
      kutipan = s?.summary || f?.summary || '';
    }

    const { system, user: isi } = buildSuggestPrompt({
      kind,
      mode,
      instruksi,
      node,
      induk,
      saudara,
      brief: readDoc(plan.id, 'docs/00-brief.md'),
      kutipan
    });

    const { text, model } = await completeTier({
      tier: 'fast',
      system,
      messages: [{ role: 'user', content: isi }],
      // Batas, bukan tagihan. Model reasoning memakai anggaran ini untuk berpikir
      // dulu sebelum menulis — lihat keterangan panjang di pipeline/interview.js.
      maxTokens: 6000,
      purpose: `roadmap:suggest:${kind}`,
      planId: plan.id,
      userId: user.id
    });

    const { saran, alasan, dibuang } = normalizeSuggestion(kind, extractJson(text), {
      kodeSah: new Set(semuaTask.map((t) => String(t.code).toUpperCase())),
      kodeSendiri
    });

    json(res, 200, {
      kind,
      id,
      sebelum: node,
      saran,
      alasan,
      dibuang,
      berubah: ringkasPerubahan(kind, node, saran),
      model
    });
  });

  /* ----------------------------------------------------------------- task */

  router.get('/api/plan/tasks/list', (req, res, { url }) => {
    const user = requireUser(req);
    const featureId = url.searchParams.get('featureId');

    if (featureId) {
      const { plan } = viaFeature(user, featureId);
      return json(res, 200, { tasks: tasksOfFeature(featureId), counts: taskCounts(plan.id) });
    }

    const plan = planFromQuery(user, url);
    const tasks = tasksOf(plan.id);

    // Kesiapan dihitung SEKALI di sini, lalu dipakai layar maupun CLI.
    //
    // Sebelumnya readyTasks() di pipeline/graph.js diekspor dan diuji tapi tidak
    // pernah dipanggil siapa pun, sementara `rancang next` menulis ulang logikanya
    // sendiri di cli/rancang.mjs. Dua salinan aturan yang sama adalah dua salinan
    // yang bisa berbeda — dan layar tidak punya satu pun dari keduanya, jadi papan
    // Kanban tidak bisa membedakan "belum dikerjakan" dari "belum BOLEH dikerjakan".
    const status = new Map(tasks.map((t) => [t.code, t.status]));
    const siap = new Set(readyTasks(tasks).map((t) => t.code));

    json(res, 200, {
      tasks: tasks.map((t) => ({
        ...t,
        ready: siap.has(t.code),
        blockedBy: t.status === 'todo' ? (t.deps || []).filter((d) => status.get(d) !== 'done') : []
      })),
      counts: taskCounts(plan.id),
      roadmap: roadmapRingkas({ features: featuresOf(plan.id), tasks })
    });
  });

  /**
   * Tanpa featureId: task diurai dari docs/03-tasks.md hasil tahap 9 — gratis,
   * dan penomoran T-xx-nya tetap sama dengan yang tertulis di dokumen.
   * Dengan featureId: model menyusun task tambahan khusus fitur itu.
   */
  router.post('/api/plan/tasks/generate', async (req, res) => {
    const user = requireUser(req);
    const { planId, featureId, force } = await readJson(req);

    if (featureId) {
      const { plan, feature } = viaFeature(user, featureId);
      // Seluruh task plan ini, BUKAN cuma kodenya. Judul dan nama fiturnya ikut
      // supaya model bisa menyatakan dependensi lintas fitur — tanpa itu, tiap
      // panggilan hanya melihat satu fitur dan mustahil menghasilkan satu pun sisi
      // lintas fitur. Terukur: 55 task, 19 dependensi, semuanya di dalam fitur
      // sendiri, dan peta urutan pengerjaan jadi rata tanpa arti.
      const namaFitur = new Map(featuresOf(plan.id).map((f) => [f.id, f.title]));
      const taskLain = tasksOf(plan.id).map((t) => ({
        code: t.code,
        title: t.title,
        feature: namaFitur.get(t.featureId) || null
      }));
      const { items, model } = await generateTasksForFeature({
        plan,
        feature,
        taskLain,
        userId: user.id
      });
      if (!items.length) throw badRequest('Model tidak menghasilkan task yang bisa dipakai');

      const created = items.map((t) => insertTask(plan.id, { ...t, featureId: feature.id }));
      syncProgressDoc(plan.id);
      syncBreakdownDoc(plan.id);
      touchPlan(plan.id);
      publish(plan.id, 'tasks.changed', { featureId: feature.id, added: created.length });
      return json(res, 200, { tasks: created, model, source: 'model' });
    }

    const plan = planFor(user, planId);
    const parsed = parseTasks(readDoc(plan.id, 'docs/03-tasks.md'));
    if (!parsed.length) {
      throw badRequest('docs/03-tasks.md belum ada isinya. Jalankan tahap Task dulu.');
    }

    // Menulis ulang daftar task menghapus task yang kodenya tidak ada lagi di dokumen —
    // berikut statusnya. Kalau yang hilang termasuk pekerjaan yang sudah dikerjakan atau
    // selesai, berhenti dan katakan; jangan hapus diam-diam.
    const berisiko = progressAtRisk(plan.id, parsed);
    if (berisiko.length && !force) {
      throw conflict(
        `${berisiko.length} task yang sudah dikerjakan akan hilang karena kodenya tidak ada lagi di dokumen.`,
        { atRisk: berisiko.map((t) => ({ code: t.code, title: t.title, status: t.status })) }
      );
    }

    // Rapikan grafnya sebelum disimpan: rujukan menggantung dibuang, siklus diputus,
    // dan urutan ditulis ulang secara topologis. Tanpa ini, satu dependensi yang salah
    // arah membuat `rancang next` tidak pernah menemukan task yang siap dikerjakan.
    const { tasks: rapi, warnings } = normalizeGraph(parsed);

    const features = featuresOf(plan.id);
    const byTitle = new Map(features.map((f) => [f.title, f.id]));
    const matched = matchTasksToFeatures(rapi, features);

    const tasks = replaceTasks(
      plan.id,
      matched.map((t) => ({ ...t, featureId: t.featureTitle ? byTitle.get(t.featureTitle) : null }))
    );
    touchPlan(plan.id);
    publish(plan.id, 'tasks.replaced', { count: tasks.length });
    json(res, 200, { tasks, source: 'dokumen', warnings });
  });

  router.post('/api/plan/tasks/create', async (req, res) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const plan = planFor(user, body.planId);
    if (!String(body.title || '').trim()) throw badRequest('Judul task masih kosong');

    const task = insertTask(plan.id, body);
    syncProgressDoc(plan.id);
    syncBreakdownDoc(plan.id);
    touchPlan(plan.id);
    publish(plan.id, 'tasks.changed', { id: task.id });
    json(res, 201, { task });
  });

  router.patch('/api/plan/tasks/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const { plan, task: sebelum } = viaTask(user, params.id);
    const patch = await readJson(req);
    const menunggu = patch.status ? dependensiBelumSelesai(plan.id, sebelum, patch.status) : [];
    const task = updateTask(plan.id, params.id, patch);
    publish(plan.id, 'tasks.changed', { id: task.id, status: task.status });
    json(res, 200, {
      task,
      counts: taskCounts(plan.id),
      warning: menunggu.length
        ? `${sebelum.code} ditandai ${patch.status} padahal ${menunggu.join(', ')} belum selesai.`
        : null
    });
  });

  router.del('/api/plan/tasks/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaTask(user, params.id);
    deleteTask(plan.id, params.id);
    publish(plan.id, 'tasks.changed', { id: params.id, deleted: true });
    json(res, 200, { ok: true, counts: taskCounts(plan.id) });
  });

  router.get('/api/plan/tasks/:id/events', (req, res, { params }) => {
    const user = requireUser(req);
    viaTask(user, params.id);
    json(res, 200, { events: taskEvents(params.id) });
  });

  // Dipakai papan Kanban saat memindahkan beberapa kartu sekaligus.
  router.post('/api/plan/tasks/bulk-status', async (req, res) => {
    const user = requireUser(req);
    const { planId, ids, status } = await readJson(req);
    const plan = planFor(user, planId);

    if (!isTaskStatus(status)) throw badRequest(`Status "${status}" tidak dikenal`);
    if (!Array.isArray(ids) || !ids.length) throw badRequest('Tidak ada task yang dipilih');

    for (const id of ids) if (taskById(plan.id, id)) updateTask(plan.id, id, { status });
    publish(plan.id, 'tasks.changed', { bulk: ids.length, status });
    json(res, 200, { tasks: tasksOf(plan.id), counts: taskCounts(plan.id) });
  });

  router.post('/api/plan/tasks/reset', async (req, res) => {
    const user = requireUser(req);
    const { planId } = await readJson(req);
    const plan = planFor(user, planId);

    run("UPDATE tasks SET status = 'todo', note = '', updated_at = ? WHERE plan_id = ?", nowIso(), plan.id);
    syncProgressDoc(plan.id);
    syncBreakdownDoc(plan.id);
    publish(plan.id, 'tasks.replaced', { reset: true });
    json(res, 200, { tasks: tasksOf(plan.id), counts: taskCounts(plan.id) });
  });

  /**
   * Aliran perubahan langsung. Papan Kanban yang terbuka ikut bergerak saat CLI
   * menandai task selesai di terminal.
   */
  router.get('/api/plan/tasks/stream', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFromQuery(user, url);

    const sse = openSse(req, res);
    sse.emit('hello', { planId: plan.id, counts: taskCounts(plan.id) });

    const off = subscribe(plan.id, ({ event, payload }) => {
      if (!sse.emit(event, payload)) off();
    });
    sse.signal.addEventListener('abort', off, { once: true });
  });

  /* ------------------------------------------------------------------ CLI */

  /**
   * Dipakai `rancang start T-01` dan `rancang done T-01`. CLI mengenal task lewat
   * kode yang tertulis di docs/03-tasks.md, bukan lewat id internal.
   */
  router.post('/api/plan/tasks/status-by-code', async (req, res) => {
    const user = requireUser(req);
    const { planId, code, status, note } = await readJson(req);
    const plan = planFor(user, planId);

    if (!isTaskStatus(status)) throw badRequest(`Status "${status}" tidak dikenal`);

    const task = taskByCode(plan.id, code);
    if (!task) throw notFound(`Task ${code} tidak ada di plan ini`);

    const menunggu = dependensiBelumSelesai(plan.id, task, status);
    const updated = updateTask(plan.id, task.id, { status, note: note ?? '', via: 'cli' });
    publish(plan.id, 'tasks.changed', { id: updated.id, status: updated.status, via: 'cli' });
    json(res, 200, {
      task: updated,
      counts: taskCounts(plan.id),
      warning: menunggu.length
        ? `${task.code} ditandai ${status} padahal ${menunggu.join(', ')} belum selesai.`
        : null
    });
  });
}
