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
    requiredAnswered: required.filter(isAnswered).length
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

    const answer = parts.length ? parts.join(' — ') : q.skipped ? '(dilewati pengguna)' : '(belum dijawab)';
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
 */
export function normalizeQuestions(items, round = 1) {
  const follow = round > 1;
  const maxRequired = follow ? 4 : MAX_REQUIRED;
  const maxOptional = follow ? 0 : MAX_OPTIONAL;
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

    out.push({ question, hint: clean(raw.hint || raw.keterangan || ''), kind, options, required: raw.required !== false });
  }

  const required = out.filter((q) => q.required).slice(0, maxRequired);
  const optional = out.filter((q) => !q.required).slice(0, maxOptional);

  // Kelebihan pertanyaan wajib diturunkan jadi opsional daripada dibuang —
  // pertanyaannya tetap berguna, hanya tidak lagi menghalangi.
  const room = Math.max(0, maxOptional - optional.length);
  const demoted = out.filter((q) => q.required).slice(maxRequired, maxRequired + room);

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
           (id, plan_id, round, position, required, question, hint, kind, options_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        planId,
        round,
        startAt + i,
        q.required ? 1 : 0,
        q.question,
        q.hint,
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

  const body = follow
    ? interviewForm.followUpFirst(ctx, interviewTranscript(plan.id))
    : interviewForm.first(ctx);

  const { text, model, fallback } = await completeTier({
    tier: 'reasoning',
    system: follow ? interviewForm.followUpSystem : interviewForm.system,
    // Bahan dari tab Konteks ikut dibaca supaya pertanyaannya tidak mengulang hal
    // yang sudah kamu jelaskan di sana.
    messages: [{ role: 'user', content: extra ? `${body}\n\n${extra}` : body }],
    maxTokens: 3000,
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
  const questions = normalizeQuestions(parsed?.questions, round);

  if (!questions.length) {
    throw new Error('Model tidak menghasilkan pertanyaan yang bisa dipakai. Coba jalankan ulang tahap ini.');
  }

  insertQuestions(plan.id, round, questions);

  return { done: false, gaps: [], assumptions, questions: questionsOf(plan.id), model, fallback };
}
