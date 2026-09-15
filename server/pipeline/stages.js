// Menjalankan satu tahap pipeline dan menjaga gerbangnya.
//
// Aturan yang dipertahankan dari versi awal Rancang: tahap tidak boleh dilompati,
// dan MEMBUKA kunci sebuah tahap otomatis membuka kunci semua tahap sesudahnya —
// karena begitu masukan berubah, hasil di bawahnya tidak bisa dipercaya lagi.

import {
  STAGES,
  STAGE_BY_ID,
  refineInstruction,
  kickoffPrompt,
  agentsPointer,
  principlesBlock,
  changeClassifier
} from './prompts.js';
import { laporanEars } from './ears.js';
import { laporanSilang } from './crosscheck.js';
import { repoBlock } from './repo.js';
import { impactOf, impactOfDocs, releasable, isApplied, normalizeEntry, MENULIS } from './change.js';
import { openChange, clearStale, staleStages, closeChange, markStale } from './change-store.js';
import { buildLock } from './lock.js';
import { CFG } from '../config.js';
import { extractJson } from '../llm/json.js';
import { streamTier, completeTier } from '../llm/router.js';
import {
  readDoc,
  writeDoc,
  upsertSection,
  readSection,
  buildProgress,
  buildCtx,
  contextBlock
} from './documents.js';
import { all, run, newId, nowIso, tx } from '../db.js';
import {
  generateQuestions,
  questionsOf,
  interviewProgress,
  resetInterview,
  lastRound,
  MAX_TOTAL_QUESTIONS
} from './interview.js';

export { STAGES, STAGE_BY_ID };

/** Metadata tahap yang aman dikirim ke browser (tanpa isi prompt). */
export const STAGE_META = STAGES.map((s) => ({
  id: s.id,
  no: s.no,
  title: s.title,
  blurb: s.blurb,
  mode: s.mode,
  file: s.file || null,
  section: s.section || null,
  needs: s.needs,
  tier: s.tier
}));

export function ensureStages(planId) {
  for (const s of STAGES) {
    run(
      'INSERT OR IGNORE INTO plan_stages (plan_id, stage_id, status) VALUES (?, ?, ?)',
      planId,
      s.id,
      'todo'
    );
  }
}

export function stageStates(planId) {
  const rows = all(
    'SELECT stage_id, status, model, updated_at, stale, truncated FROM plan_stages WHERE plan_id = ?',
    planId
  );
  const map = Object.fromEntries(rows.map((r) => [r.stage_id, r]));
  const out = {};
  for (const s of STAGES) {
    const row = map[s.id] || { status: 'todo', model: null, updated_at: null };
    out[s.id] = {
      status: row.status,
      model: row.model,
      updatedAt: row.updated_at,
      // Basi berarti "isinya tidak bisa dipercaya lagi", BUKAN "terbuka kuncinya".
      // Dokumennya tetap terbaca dan kuncinya tetap terpasang; ini penanda supaya
      // kamu tahu mana yang perlu diperiksa, bukan perintah mengulang.
      stale: Boolean(row.stale),
      // Jawaban model terpotong batas panjang. Ikut menentukan vonis kesiapan,
      // bukan sekadar notifikasi sekilas yang hilang begitu halaman berpindah.
      truncated: Boolean(row.truncated),
      open: s.needs.every((n) => map[n]?.status === 'locked')
    };
  }
  return out;
}

export const gateOpen = (planId, stage) => {
  const states = stageStates(planId);
  return stage.needs.every((n) => states[n]?.status === 'locked');
};

function setStage(planId, stageId, patch) {
  run(
    `UPDATE plan_stages SET status = COALESCE(?, status), model = COALESCE(?, model),
       truncated = COALESCE(?, truncated), updated_at = ?
     WHERE plan_id = ? AND stage_id = ?`,
    patch.status ?? null,
    patch.model ?? null,
    patch.truncated === undefined ? null : patch.truncated ? 1 : 0,
    nowIso(),
    planId,
    stageId
  );
  run('UPDATE plans SET updated_at = ? WHERE id = ?', nowIso(), planId);
}

/**
 * Temuan audit berlabel [BLOCKER] yang masih tertulis di dokumen audit.
 *
 * Sengaja dibaca dari dokumennya, bukan dari tabel terpisah: audit ditulis ulang setiap
 * kali tahapnya dijalankan, jadi dokumen itu selalu jadi kebenaran terbaru. Membereskan
 * temuan berarti memperbaiki PRD lalu menjalankan ulang audit — dan kalau benar-benar
 * beres, labelnya tidak muncul lagi.
 */
export function blockerFindings(planId) {
  const doc = readDoc(planId, 'docs/04-audit.md');
  return [...String(doc).matchAll(/^#{2,4}\s*\d*\.?\s*\[BLOCKER\]\s*(.+)$/gim)].map((m) => m[1].trim());
}

/** Kunci atau buka kunci. Membuka kunci merambat ke seluruh tahap sesudahnya. */
export function setLock(planId, stageId, locked) {
  const stage = STAGE_BY_ID[stageId];
  if (!stage) throw new Error('Tahap tidak dikenal');
  const states = stageStates(planId);

  if (locked) {
    if (states[stageId].status === 'todo') throw new Error('Jalankan tahap ini dulu sebelum dikunci');

    // Gerbang audit. Sebelumnya audit hanya melaporkan: temuannya diteruskan ke tahap
    // Task lewat ctx.audit, tapi tidak ada satu pun yang menyuruh menyelesaikannya —
    // jadi kontradiksi yang SUDAH ketahuan mengalir utuh ke daftar task. Pada uji nyata
    // ada 12 temuan sah dan tidak satu pun tertangani.
    if (stageId === 'audit') {
      const sisa = blockerFindings(planId);
      if (sisa.length) {
        throw new Error(
          `Masih ada ${sisa.length} temuan [BLOCKER] yang belum dibereskan. ` +
            `Perbaiki PRD-nya lewat "Minta perubahan" atau tab Chat, jalankan ulang Audit, ` +
            `lalu kunci. Temuan pertama: ${sisa[0]}`
        );
      }
    }

    setStage(planId, stageId, { status: 'locked' });
    return;
  }

  tx(() => {
    let reached = false;
    for (const s of STAGES) {
      if (s.id === stageId) reached = true;
      if (reached && states[s.id].status === 'locked') setStage(planId, s.id, { status: 'draft' });
    }
  });
}

/* --------------------------------------------------------------- riwayat */

export function chatHistory(planId, channel) {
  return all(
    'SELECT id, role, content, created_at FROM chat_messages WHERE plan_id = ? AND channel = ? ORDER BY created_at',
    planId,
    channel
  );
}

function addMessage(planId, channel, role, content) {
  const id = newId();
  run(
    'INSERT INTO chat_messages (id, plan_id, channel, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    planId,
    channel,
    role,
    content,
    nowIso()
  );
  return id;
}

function clearChannel(planId, channel) {
  run('DELETE FROM chat_messages WHERE plan_id = ? AND channel = ?', planId, channel);
}

/* ----------------------------------------------------- interogasi form */

// Penjaga loop, bukan target. Dulu nilainya 2 dan itulah batas sebenarnya —
// akibatnya ide sederhana dipaksa melewati putaran kedua yang tidak perlu, sementara
// ide rumit dipotong tepat saat interogasinya mulai dalam. Sekarang yang menghentikan
// ada dua: model menyatakan `done`, atau jatah MAX_TOTAL_QUESTIONS habis. Angka ini
// hanya jaring terakhir supaya tidak ada plan yang berputar tanpa ujung.
const MAX_ROUNDS = 6;

async function runInterview({ plan, mode, emit, signal, userId, ctx, extra }) {
  const round = mode === 'continue' ? lastRound(plan.id) + 1 : 1;
  if (mode === 'run') resetInterview(plan.id);

  emit('start', { stage: 'interrogate', mode, tier: 'reasoning', round });

  // Berhenti kalau jatah pertanyaan sudah habis atau putaran sudah kelewat banyak.
  // Keduanya ditegakkan di sini, bukan diserahkan pada kepatuhan model.
  const askedSoFar = questionsOf(plan.id).length;
  if (round > MAX_ROUNDS || askedSoFar >= MAX_TOTAL_QUESTIONS) {
    addMessage(plan.id, 'interrogate', 'assistant', 'Cukup. Lanjut ke tahap Brief.');
    setStage(plan.id, 'interrogate', { status: 'draft' });
    emit('done', {
      stage: 'interrogate',
      interview: { done: true, questions: questionsOf(plan.id), progress: interviewProgress(plan.id) },
      stages: stageStates(plan.id)
    });
    return { content: '', model: '' };
  }

  const result = await generateQuestions({ plan, round, ctx, extra, signal, userId });

  tx(() => {
    if (result.assumptions.length) {
      addMessage(
        plan.id,
        'interrogate',
        'assistant',
        `## Asumsi yang terpaksa kuambil kalau kamu diam\n\n${result.assumptions.map((a) => `- ${a}`).join('\n')}`
      );
    }
    if (result.done) {
      const gaps = result.gaps.length
        ? `\n\nLubang yang kuterima sebagai asumsi terbuka:\n\n${result.gaps.map((g) => `- ${g}`).join('\n')}`
        : '';
      addMessage(plan.id, 'interrogate', 'assistant', `Cukup. Lanjut ke tahap Brief.${gaps}`);
    }
    setStage(plan.id, 'interrogate', { status: 'draft', model: result.model });
  });

  if (result.fallback) emit('fallback', result.fallback);
  emit('model', { model: result.model });
  emit('done', {
    stage: 'interrogate',
    model: result.model,
    interview: { done: result.done, questions: questionsOf(plan.id), progress: interviewProgress(plan.id) },
    stages: stageStates(plan.id)
  });

  return { content: '', model: result.model };
}

/* -------------------------------------------------------------- eksekusi */

// Model kadang membungkus seluruh dokumen dalam pagar kode meski sudah dilarang.
const unwrapFence = (s) => s.replace(/^```(?:markdown|md)?\s*\n([\s\S]*)\n```\s*$/, '$1').trim();

/**
 * Jalankan sebuah tahap dan alirkan hasilnya lewat `emit`.
 * `mode`: 'run' (tulis dari nol) | 'reply' (khusus tahap percakapan) | 'refine' (revisi).
 */
export async function runStage({ plan, stageId, mode = 'run', message = '', emit, signal, userId }) {
  const stage = STAGE_BY_ID[stageId];
  if (!stage) throw new Error('Tahap tidak dikenal');

  if (!gateOpen(plan.id, stage)) {
    const missing = stage.needs.map((n) => STAGE_BY_ID[n].title).join(', ');
    throw new Error(`Tahap "${stage.title}" masih terkunci. Selesaikan dan kunci dulu: ${missing}.`);
  }

  // Status tahap SEBELUM dijalankan. Dipakai di bawah untuk memutuskan apakah
  // kuncinya boleh dipertahankan; sesudah tahapnya jalan, nilainya sudah berubah.
  const sebelumnya = stageStates(plan.id)[stageId]?.status;

  const ctx = buildCtx(plan);
  const extra = contextBlock(plan.id);

  // Prinsip workspace mengikat SEMUA tahap, termasuk interogasi. Dirakit sekali di
  // sini supaya tidak ada cabang penyusunan pesan di bawah yang bisa melewatkannya.
  const prinsip = principlesBlock(ctx.principles);

  // Ringkasan kode yang sudah ada. Ditaruh SESUDAH prinsip: prinsip adalah aturan
  // yang kamu tetapkan, sedangkan ini keadaan yang kebetulan berlaku — kalau
  // keduanya bertabrakan, yang kamu tetapkan harus menang.
  const kode = repoBlock(ctx.repo);

  // Interogasi mode form punya jalur sendiri: keluarannya JSON terstruktur yang
  // langsung jadi baris pertanyaan, bukan dokumen markdown, jadi tidak lewat pipa
  // streaming teks di bawah.
  if (stageId === 'interrogate' && plan.interview_mode === 'form') {
    return runInterview({ plan, mode, emit, signal, userId, ctx, extra: joinBlok(prinsip, kode, extra) });
  }

  // Tahap Audit menerima dua daftar yang SUDAH dihitung kode, bukan diserahkan ke
  // model: bentuk kalimat EARS, dan selisih antar bagian dokumen. Keduanya punya
  // jawaban pasti, dan model yang diminta mencarinya sendiri akan melewatkan
  // sebagian sekaligus mengarang sebagian.
  //
  // Pemeriksaan silang khususnya mengubah sifat gerbang ini. Sebelumnya temuan
  // jenis "berkas X disebut tapi tidak ada di pohon" lahir dari undian model, jadi
  // ia berganti-ganti tiap kali sebuah tahap dijalankan ulang — terukur empat ronde
  // berturut-turut tanpa pernah konvergen. Sekarang ia turunan pasti dari isi
  // dokumen: selama dokumennya tidak berubah, temuannya juga tidak.
  const ears = stageId === 'audit' ? laporanEars(ctx.prd) : '';
  // PRD MENTAH, bukan ctx.prd. buildCtx menjalankan stripMarkers() sehingga penanda
  // <!-- rancang:contract --> hilang — dan crosscheck membaca bagian lewat penanda
  // itu. Memberinya ctx.prd membuat seluruh pemeriksaan membalas kosong TANPA
  // error, dan tahap Audit menulis "blok PEMERIKSAAN SILANG tidak dikirim" sementara
  // laporannya sebenarnya tersusun dengan benar di sisi lain. Kegagalan senyap yang
  // hanya terlihat kalau keluaran auditnya dibaca sampai bagian itu.
  const silang =
    stageId === 'audit'
      ? laporanSilang({ prd: readDoc(plan.id, 'docs/02-prd.md'), stack: ctx.stack })
      : '';

  let messages;

  if (stage.mode === 'chat') {
    if (mode === 'reply') {
      if (!message.trim()) throw new Error('Jawaban masih kosong');
      addMessage(plan.id, 'interrogate', 'user', message.trim());
    } else {
      clearChannel(plan.id, 'interrogate');
      addMessage(plan.id, 'interrogate', 'user', joinBlok(prinsip, kode, stage.first(ctx), extra));
    }
    messages = chatHistory(plan.id, 'interrogate').map(({ role, content }) => ({ role, content }));
  } else if (mode === 'refine') {
    if (!message.trim()) throw new Error('Permintaan perubahan masih kosong');
    const doc = readDoc(plan.id, stage.file);
    const current = stage.section ? readSection(doc, stage.section) : doc;
    if (!current) throw new Error('Belum ada dokumen untuk direvisi');
    messages = [
      { role: 'user', content: joinBlok(prinsip, kode, refineInstruction(current, message.trim()), extra) }
    ];
  } else {
    messages = [{ role: 'user', content: joinBlok(prinsip, kode, stage.first(ctx), extra, ears, silang) }];
  }

  emit('start', { stage: stageId, mode, tier: stage.tier });

  let text = '';
  let usedModel = '';
  let finish = '';

  for await (const ev of streamTier({
    tier: stage.tier,
    system: stage.system,
    messages,
    // Anggaran token per tahap, bukan satu angka untuk semuanya.
    //
    // Terukur: tahap Audit membalas isi KOSONG pada empat dari tujuh kali dijalankan,
    // dan dua kali di antaranya sampai kehabisan jatah ulang sehingga tahapnya gagal
    // total. Karena Audit gerbang keras, kegagalannya menghentikan Task, Aturan Agent,
    // dan seluruh dekomposisi — plan-nya tidak pernah selesai.
    //
    // Sebabnya bukan modelnya, melainkan bentuk pekerjaannya: Audit adalah prompt
    // terpanjang di aplikasi ini (brief + stack + PRD 90 ribu karakter) dan menuntut
    // penalaran panjang sebelum menulis. Porsi berpikirnya terukur berayun antara
    // 13.181 dan 25.073 token pada prompt yang sama persis. Dengan satu anggaran untuk
    // semua tahap, ayunan atas itu memakan seluruh jatah dan tidak menyisakan jawaban.
    //
    // Dinyatakan sebagai PENGALI, bukan angka mati: ia ikut naik-turun bersama
    // MAX_TOKENS yang dipasang admin, jadi tidak ada satu pun angka yang harus
    // ditebak ulang saat gateway atau modelnya diganti.
    maxTokens: Math.round(CFG.maxTokens * (stage.budget || 1)),
    signal,
    purpose: `stage:${stageId}`,
    planId: plan.id,
    userId
  })) {
    if (ev.type === 'model') {
      usedModel = ev.model;
      emit('model', { model: ev.model });
    } else if (ev.type === 'fallback') {
      // Model pilihan pemakai dilewati. Diteruskan apa adanya supaya layar bisa
      // mengatakannya; tahapnya sendiri tetap lanjut dengan model cadangan.
      emit('fallback', { from: ev.from, to: ev.to, reason: ev.reason });
    } else if (ev.type === 'delta') {
      text += ev.text;
      emit('delta', { t: ev.text });
    } else if (ev.type === 'reasoning') {
      emit('reasoning', { t: ev.text });
    } else if (ev.type === 'restart') {
      // Model sebelumnya gagal di tengah jalan: penerima harus membuang teks parsial.
      text = '';
      usedModel = ev.model;
      emit('restart', { model: ev.model });
    } else if (ev.type === 'end') {
      usedModel = ev.model;
      finish = ev.finish;
      if (ev.text) text = ev.text;
    }
  }

  const clean = unwrapFence(text);
  if (!clean) throw new Error('Model mengembalikan jawaban kosong. Coba jalankan ulang tahap ini.');

  // Dicatat di riwayat tiap dokumen: tahap mana yang menulisnya, dan model mana
  // yang dipakai. Itulah yang membuat pertanyaan "kenapa dokumen ini berubah"
  // bisa dijawab, bukan sekadar "kapan".
  const jejak = { source: `stage:${stageId}`, model: usedModel };

  // Apakah dokumen utamanya benar-benar berubah. writeDoc mengembalikan false
  // untuk isi yang sama persis — sinyal yang sudah ada sejak riwayat dokumen
  // dibangun, dan ternyata sinyal itu juga yang memotong rambatan basi.
  let dokumenBerubah = true;
  let kunciDipertahankan = false;

  tx(() => {
    if (stage.mode === 'chat') {
      addMessage(plan.id, 'interrogate', 'assistant', clean);
    } else if (stage.section) {
      dokumenBerubah = writeDoc(
        plan.id,
        stage.file,
        upsertSection(readDoc(plan.id, stage.file), stage.section, clean),
        jejak
      );
    } else {
      dokumenBerubah = writeDoc(plan.id, stage.file, clean + '\n', jejak);
    }

    if (stageId === 'tasks') writeDoc(plan.id, 'docs/progress.md', buildProgress(clean), jejak);
    if (stageId === 'agentkit') {
      writeDoc(plan.id, 'docs/05-kickoff.md', kickoffPrompt(plan.name), jejak);
      // Kontrak agent disusun kode, bukan model — lihat alasannya di lock.js.
      // Model sengaja dikosongkan di jejak keduanya: tidak ada model yang menulis ini.
      writeDoc(plan.id, 'docs/07-lock.md', buildLock(plan.id, plan.name), { source: jejak.source });
      writeDoc(plan.id, 'AGENTS.md', agentsPointer(plan.name), { source: jejak.source });
    }

    // Revisi TIDAK membuang kunci; penulisan ulang dari nol membuangnya.
    //
    // Bedanya nyata bagi pengguna. `refine` adalah perubahan yang dia sebutkan
    // sendiri kalimat per kalimat, jadi hasilnya sudah dia setujui di muka —
    // menurunkannya jadi draf hanya menutup gerbang tahap berikutnya tanpa alasan.
    // Terukur pada uji nyata: merevisi Kontrak Teknis membuat perintah berikutnya
    // membalas "Tahap Audit masih terkunci. Selesaikan dan kunci dulu: Kontrak
    // Teknis" — kesalahan yang muncul satu langkah setelah penyebabnya, di tempat
    // yang salah, dan tanpa satu pun petunjuk di titik revisi. Itu jalur perbaikan
    // yang paling sering dipakai, karena gerbang audit memulangkan orang ke sana.
    //
    // `run` tetap menurunkan jadi draf: menulis ulang seluruh bagian dari nol
    // menghasilkan dokumen yang belum pernah dibaca siapa pun.
    kunciDipertahankan = mode === 'refine' && sebelumnya === 'locked';
    setStage(plan.id, stageId, {
      status: kunciDipertahankan ? 'locked' : 'draft',
      model: usedModel,
      truncated: finish === 'length'
    });
  });

  const perubahan = tandaiSelesai(plan.id, stageId, dokumenBerubah);

  // Tahap sesudahnya membaca dokumen yang barusan berubah, jadi isinya belum tentu
  // sejalan lagi. Sebelumnya ini HANYA terjadi lewat alur "Minta perubahan";
  // menjalankan ulang sebuah tahap secara langsung tidak menandai apa pun, dan
  // Audit yang sudah terkunci tetap mengaku sejalan dengan PRD yang sudah berubah.
  let basiBaru = [];
  if (dokumenBerubah) {
    const ditulis = stage.section ? [`prd:${stage.section}`] : MENULIS[stageId] || [];
    basiBaru = markStale(
      plan.id,
      impactOfDocs(ditulis).filter((t) => t !== stageId)
    );
  }

  emit('done', {
    stage: stageId,
    file: stage.file || null,
    content: clean,
    model: usedModel,
    truncated: finish === 'length',
    change: perubahan,
    lockKept: kunciDipertahankan,
    stale: basiBaru,
    stages: stageStates(plan.id)
  });

  return { content: clean, model: usedModel };
}

/**
 * Perbarui penanda basi setelah sebuah tahap selesai dijalankan ulang.
 *
 * Dua hal terjadi di sini, dan yang kedua yang benar-benar menghemat waktu:
 *
 * 1. Tahap yang barusan dijalankan lepas dari status basi. Itu jelas.
 * 2. Kalau dokumennya ternyata SAMA PERSIS dengan sebelumnya, seluruh tahap di
 *    bawahnya ikut lepas — masukan mereka tidak berubah, jadi keluaran lama
 *    mereka masih sah. Ini bukan menebak bahwa modelnya akan menghasilkan hal
 *    yang sama; ini menyatakan tidak ada alasan menjalankannya sama sekali.
 *
 * Tanpa bagian kedua, analisis dampak tidak menghemat apa pun: pipeline ini
 * rantai lurus, jadi "semua tahap sesudah N" dan "semua yang membaca keluaran N"
 * kebetulan himpunan yang sama persis untuk kesebelas tahap — terukur.
 */
function tandaiSelesai(planId, stageId, dokumenBerubah) {
  const perubahan = openChange(planId);
  if (!perubahan) {
    clearStale(planId, [stageId]);
    return null;
  }

  return tx(() => {
    clearStale(planId, [stageId]);

    if (!dokumenBerubah) {
      const lepas = releasable(staleStages(planId), [stageId], perubahan.entry);
      if (lepas.length) {
        clearStale(planId, lepas);
        console.log(
          `[change] ${stageId} menghasilkan dokumen yang sama — ${lepas.length} tahap dilepas: ${lepas.join(', ')}`
        );
      }
    }

    const sisa = staleStages(planId);
    if (isApplied(perubahan.affected, sisa)) {
      closeChange(planId, perubahan.id, 'applied');
      return { ...perubahan, status: 'applied', remaining: [] };
    }
    return { ...perubahan, remaining: perubahan.affected.filter((t) => sisa.includes(t)) };
  });
}

/**
 * Tentukan dari tahap mana sebuah permintaan perubahan harus dikerjakan.
 *
 * Hanya bagian ini yang diserahkan ke model — pertanyaan penilaian yang tidak
 * punya jawaban pasti. Tahap mana yang jadi basi karenanya dihitung kode di
 * pipeline/change.js, karena itu turunan pasti dari dokumen apa yang dibaca tiap
 * tahap. Pola yang sama dengan lock.js dan ears.js.
 */
export async function proposeChange({ plan, request, signal, userId }) {
  const ctx = buildCtx(plan);
  const daftar = STAGES.map((s) => `  ${s.id} (${s.no}. ${s.title}) — ${s.blurb}`).join('\n');

  const { text, model } = await completeTier({
    tier: 'fast',
    system: changeClassifier.system,
    messages: [{ role: 'user', content: changeClassifier.first(ctx, request, daftar) }],
    maxTokens: 4000,
    signal,
    purpose: 'change:classify',
    planId: plan.id,
    userId
  });

  const parsed = extractJson(text) || {};
  const entry = normalizeEntry(parsed.entry);
  return { entry, affected: impactOf(entry), reason: String(parsed.reason || '').slice(0, 500), model };
}

/** Gabung beberapa blok prompt, buang yang kosong. Urutannya urutan penulisan. */
function joinBlok(...blok) {
  return blok
    .map((b) => String(b || '').trim())
    .filter(Boolean)
    .join('\n\n');
}
