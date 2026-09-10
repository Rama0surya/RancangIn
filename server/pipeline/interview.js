// Interogasi mode form: model menyusun pertanyaan terstruktur, pengguna menjawab
// satu per satu, dan tiap jawaban tersimpan begitu diisi.
//
// Jawaban disimpan di baris pertanyaannya sendiri, bukan di tabel terpisah, supaya
// autosave cukup satu UPDATE tanpa join — penting karena satu klik chip langsung
// menembak server.

import { all, get, run, tx, newId, nowIso } from '../db.js';
import { completeTier } from '../llm/router.js';
import { extractJson } from '../llm/json.js';
import { interviewForm } from './prompts.js';

const KINDS = new Set(['text', 'single', 'multi']);
const MAX_REQUIRED = 5;
const MAX_OPTIONAL = 4;

// Plafon keseluruhan, bukan target. Model boleh — dan sebaiknya — berhenti jauh
// sebelum ini; delapan pertanyaan yang cukup lebih baik daripada tujuh belas yang
// dipaksakan. Angka ini hanya menjaga interogasi tidak berputar tanpa ujung pada
// ide yang memang rumit. Batas per putaran tetap ada di normalizeQuestions.
export const MAX_TOTAL_QUESTIONS = 17;

const clean = (s) =>
  String(s ?? '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .trim();

const parseArr = (raw) => {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

const rowToQuestion = (r) => ({
  id: r.id,
  round: r.round,
  position: r.position,
  required: Boolean(r.required),
  question: r.question,
  hint: r.hint,
  kind: r.kind,
  options: parseArr(r.options_json),
  choices: parseArr(r.choices_json),
  suggestion: r.suggestion || '',
  answerText: r.answer_text,
  skipped: Boolean(r.skipped),
  answeredAt: r.answered_at
});

/* ------------------------------------------------------------------- baca */

export const questionsOf = (planId) =>
  all('SELECT * FROM interview_questions WHERE plan_id = ? ORDER BY round, position', planId).map(rowToQuestion);

export const lastRound = (planId) =>
  get('SELECT COALESCE(MAX(round), 0) AS r FROM interview_questions WHERE plan_id = ?', planId).r;

/** Sebuah pertanyaan dianggap terjawab kalau ada pilihan, ada teks, atau sengaja dilewati. */
const isAnswered = (q) => q.skipped || q.choices.length > 0 || q.answerText.trim().length > 0;

export function interviewProgress(planId) {
  const qs = questionsOf(planId);
  const required = qs.filter((q) => q.required);
  return {
    total: qs.length,
    answered: qs.filter(isAnswered).length,
    requiredTotal: required.length,
    requiredAnswered: required.filter(isAnswered).length,
    // Jumlah pertanyaan tidak lagi tetap, jadi layar butuh tahu di putaran mana ia
    // berada dan berapa sisa jatahnya — menampilkan "3/9" saat penyebutnya masih
    // bisa tumbuh justru menyesatkan.
    round: qs.length ? qs[qs.length - 1].round : 0,
    asked: qs.length,
    budgetLeft: Math.max(0, MAX_TOTAL_QUESTIONS - qs.length)
  };
}

/* ---------------------------------------------------------------- simpan */

/** Autosave satu jawaban. Hanya field yang dikirim yang berubah. */
export function saveAnswer(planId, id, patch) {
  const row = get('SELECT * FROM interview_questions WHERE id = ? AND plan_id = ?', id, planId);
  if (!row) return null;

  let choices = patch.choices === undefined ? parseArr(row.choices_json) : patch.choices.map(clean).filter(Boolean);
  let answerText = patch.text === undefined ? row.answer_text : String(patch.text);
  let finalSkipped = patch.skipped === undefined ? Boolean(row.skipped) : Boolean(patch.skipped);

  if (patch.skipped === true) {
    // Melewati berarti membuang jawaban yang sudah ada. Tanpa ini tombol "Lewati"
    // diam saja pada pertanyaan yang terlanjur diisi, dan terasa rusak.
    choices = [];
    answerText = '';
  } else {
    // Sebaliknya, menjawab membatalkan status "dilewati" dengan sendirinya —
    // pengguna tidak perlu menekan apa pun untuk mengurungkan.
    if (choices.length > 0 || answerText.trim().length > 0) finalSkipped = false;
  }

  const touched = choices.length > 0 || answerText.trim().length > 0;

  run(
    `UPDATE interview_questions
       SET choices_json = ?, answer_text = ?, skipped = ?, answered_at = ?
     WHERE id = ? AND plan_id = ?`,
    JSON.stringify(choices),
    answerText,
    finalSkipped ? 1 : 0,
    touched || finalSkipped ? nowIso() : null,
    id,
    planId
  );

  run('UPDATE plans SET updated_at = ? WHERE id = ?', nowIso(), planId);
  return rowToQuestion(get('SELECT * FROM interview_questions WHERE id = ?', id));
}

/**
 * Susulkan saran untuk satu pertanyaan yang belum punya.
 *
 * Jalur susulan, bukan jalur utama: saran normalnya lahir bersama pertanyaannya
 * tanpa biaya tambahan. Ini hanya untuk baris lama yang dibuat sebelum kolomnya
 * ada. Memakai tier `fast` — paling murah, dan tugasnya memang ringan.
 */
export async function suggestAnswer({ plan, id, ctx, signal, userId }) {
  const row = get('SELECT * FROM interview_questions WHERE id = ? AND plan_id = ?', id, plan.id);
  if (!row) return null;

  const q = rowToQuestion(row);
  if (q.suggestion) return q;

  const pilihan = q.options.length ? `\nPilihan yang tersedia: ${q.options.join(', ')}` : '';
  const { text } = await completeTier({
    tier: 'fast',
    system:
      'Kamu menebak jawaban yang paling masuk akal untuk sebuah pertanyaan perencanaan produk. ' +
      'Balas HANYA jawabannya, satu kalimat, tanpa pembuka dan tanpa tanda kutip.',
    messages: [
      {
        role: 'user',
        content: `IDE:\n${ctx.idea}\n\nPERTANYAAN: ${q.question}${pilihan}\n\nJawaban tebakanmu:`
      }
    ],
    // 600, bukan 200. ds/deepseek-v4-flash — model bawaan sekarang — adalah model
    // reasoning: ia menghabiskan token untuk berpikir SEBELUM menulis jawaban.
    // Terukur langsung: 50 token menghasilkan jawaban KOSONG (habis di reasoning,
    // finish_reason "length"), dan pada anggaran 200 token berpikirnya sendiri
    // berayun antara 67 dan 112. Marginnya terlalu tipis — satu lonjakan berpikir
    // membuat saran jawaban hilang tanpa jejak. Token di sini tidak menagih kredit.
    maxTokens: 600,
    signal,
    purpose: 'interview:suggest',
    planId: plan.id,
    userId
  });

  const suggestion = clean(text).split('\n')[0].slice(0, 300);
  if (!suggestion) return q;

  run('UPDATE interview_questions SET suggestion = ? WHERE id = ? AND plan_id = ?', suggestion, id, plan.id);
  return rowToQuestion(get('SELECT * FROM interview_questions WHERE id = ?', id));
}

export function resetInterview(planId) {
  tx(() => {
    run('DELETE FROM interview_questions WHERE plan_id = ?', planId);
    run("DELETE FROM chat_messages WHERE plan_id = ? AND channel = 'interrogate'", planId);
  });
}

/* -------------------------------------------------------------- transkrip */

/**
 * Rangkai tanya-jawab jadi teks. Ini yang dibaca tahap Brief lewat buildCtx, jadi
 * bentuknya sengaja dibuat mirip transkrip percakapan supaya prompt tahap 2 sampai
 * 10 tidak perlu diubah sama sekali.
 */
export function interviewTranscript(planId) {
  const qs = questionsOf(planId);
  if (!qs.length) return '';

  const lines = [];
  let round = 0;

  qs.forEach((q, i) => {
    if (q.round !== round) {
      round = q.round;
      lines.push(`${i ? '\n' : ''}--- Putaran ${round} ---`);
    }

    const parts = [];
    if (q.choices.length) parts.push(q.choices.join(', '));
    if (q.answerText.trim()) parts.push(q.answerText.trim());

    // Pertanyaan yang dilewati dulu menjadi lubang — tahap Brief membaca
    // "(dilewati pengguna)" lalu tetap harus mengarang sendiri. Sekarang saran
    // yang sudah disusun model dipakai, dan dilabeli jujur sebagai asumsi supaya
    // tahap berikutnya tahu mana yang datang dari pengguna dan mana yang tidak.
    const answer = parts.length
      ? parts.join(' — ')
      : q.skipped
        ? q.suggestion
          ? `(dilewati — asumsi model: ${q.suggestion})`
          : '(dilewati pengguna)'
        : '(belum dijawab)';

    lines.push(`\nPERTANYAAN: ${q.question}\nJAWABAN: ${answer}`);
  });

  return lines.join('\n');
}

/* ------------------------------------------------------------- penyusunan */

/**
 * Bersihkan dan batasi bentuk pertanyaan dari model.
 *
 * Batas jumlah ditegakkan di sini, bukan diserahkan pada kepatuhan model — terukur:
 * pada putaran susulan model pernah mengembalikan 5 pertanyaan padahal diminta
 * maksimal 4, dan tanpa penjagaan ini formnya terus membengkak tiap putaran.
 *
 * `budget` adalah sisa jatah keseluruhan (MAX_TOTAL_QUESTIONS dikurangi yang sudah
 * ditanyakan). Batas per putaran dan plafon keseluruhan keduanya berlaku; yang
 * lebih ketat yang menang.
 */
export function normalizeQuestions(items, round = 1, budget = MAX_TOTAL_QUESTIONS) {
  const follow = round > 1;
  const room = Math.max(0, Number.isFinite(budget) ? budget : MAX_TOTAL_QUESTIONS);
  const maxRequired = Math.min(follow ? 4 : MAX_REQUIRED, room);
  const maxOptional = Math.min(follow ? 0 : MAX_OPTIONAL, Math.max(0, room - maxRequired));
  const out = [];

  for (const raw of items || []) {
    const question = clean(raw.question || raw.pertanyaan || raw.text || '');
    if (!question) continue;

    let kind = KINDS.has(raw.kind) ? raw.kind : 'text';
    let options = Array.isArray(raw.options) ? raw.options.map(clean).filter(Boolean).slice(0, 6) : [];

    // Bentuk dan isi harus konsisten: pilihan tanpa opsi tidak bisa diklik, dan
    // opsi pada pertanyaan terbuka hanya membingungkan.
    if (kind === 'text') options = [];
    else if (!options.length) kind = 'text';

    // "Lainnya" selalu disediakan antarmuka; kalau model tetap menuliskannya,
    // buang supaya tidak muncul dua kali.
    options = options.filter((o) => !/^(lainnya|other|lain-lain)$/i.test(o));

    out.push({
      question,
      hint: clean(raw.hint || raw.keterangan || ''),
      // Jawaban yang dipakai kalau pertanyaan ini dilewati. Dibuat bersamaan dengan
      // pertanyaannya, jadi tidak ada panggilan model tambahan untuk memperolehnya.
      suggestion: clean(raw.suggestion || raw.saran || raw.assumedAnswer || ''),
      kind,
      options,
      required: raw.required !== false
    });
  }

  const required = out.filter((q) => q.required).slice(0, maxRequired);
  const optional = out.filter((q) => !q.required).slice(0, maxOptional);

  // Kelebihan pertanyaan wajib diturunkan jadi opsional daripada dibuang —
  // pertanyaannya tetap berguna, hanya tidak lagi menghalangi.
  const spare = Math.max(0, maxOptional - optional.length);
  const demoted = out.filter((q) => q.required).slice(maxRequired, maxRequired + spare);

  return [...required, ...optional, ...demoted.map((q) => ({ ...q, required: false }))];
}

function insertQuestions(planId, round, items) {
  const startAt = get(
    'SELECT COALESCE(MAX(position), -1) + 1 AS p FROM interview_questions WHERE plan_id = ?',
    planId
  ).p;

  tx(() => {
    items.forEach((q, i) => {
      run(
        `INSERT INTO interview_questions
           (id, plan_id, round, position, required, question, hint, suggestion, kind, options_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        planId,
        round,
        startAt + i,
        q.required ? 1 : 0,
        q.question,
        q.hint,
        q.suggestion || '',
        q.kind,
        JSON.stringify(q.options),
        nowIso()
      );
    });
  });
}

/**
 * Susun pertanyaan untuk sebuah putaran.
 *
 * Putaran 1 berangkat dari ide mentah. Putaran berikutnya membaca jawaban yang sudah
 * masuk, lalu memutuskan sendiri: menggali lagi, atau menyatakan cukup.
 * Mengembalikan { done, gaps, assumptions, questions, model }.
 */
export async function generateQuestions({ plan, round = 1, ctx, extra = '', signal, userId }) {
  const follow = round > 1;
  const asked = questionsOf(plan.id).length;
  const budget = Math.max(0, MAX_TOTAL_QUESTIONS - asked);

  const body = follow
    ? interviewForm.followUpFirst(ctx, interviewTranscript(plan.id))
    : interviewForm.first(ctx);

  const { text, model, fallback } = await completeTier({
    tier: 'reasoning',
    system: follow ? interviewForm.followUpSystem({ asked, budget }) : interviewForm.system,
    // Bahan dari tab Konteks ikut dibaca supaya pertanyaannya tidak mengulang hal
    // yang sudah kamu jelaskan di sana.
    messages: [{ role: 'user', content: extra ? `${body}\n\n${extra}` : body }],
    // BATAS, bukan tagihan: model tetap hanya menagih token yang benar-benar
    // dihasilkan. Angkanya dinaikkan karena ds/deepseek-v4-flash — model bawaan
    // sekarang — adalah model reasoning, dan pada API ini token BERPIKIR ikut
    // dihitung ke dalam batas yang sama dengan jawabannya.
    //
    // Terukur langsung pada prompt interogasi asli:
    //   batas  3.000 -> berpikir 2.348, JSON terpotong di tengah, tahap GAGAL
    //   batas  6.000 -> berpikir 2.793, JSON utuh
    //   batas 10.000 -> berpikir 2.903, JSON utuh
    // Porsi berpikirnya sendiri berayun 2.348-3.472 tergantung rumitnya prompt,
    // jadi angka di bawah menyediakan ruang untuk ayunan itu ditambah jawabannya.
    maxTokens: 10000,
    signal,
    purpose: `interview:round-${round}`,
    planId: plan.id,
    userId
  });

  const parsed = extractJson(text);

  if (parsed?.done === true) {
    return {
      done: true,
      gaps: (Array.isArray(parsed.gaps) ? parsed.gaps : []).map(clean).filter(Boolean),
      assumptions: [],
      questions: questionsOf(plan.id),
      model,
      fallback
    };
  }

  const assumptions = (Array.isArray(parsed?.assumptions) ? parsed.assumptions : []).map(clean).filter(Boolean);
  const questions = normalizeQuestions(parsed?.questions, round, budget);

  if (!questions.length) {
    throw new Error('Model tidak menghasilkan pertanyaan yang bisa dipakai. Coba jalankan ulang tahap ini.');
  }

  insertQuestions(plan.id, round, questions);

  return { done: false, gaps: [], assumptions, questions: questionsOf(plan.id), model, fallback };
}
