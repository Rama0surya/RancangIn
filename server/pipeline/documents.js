// Dokumen milik sebuah plan: disimpan di tabel `documents`, diekspor jadi file
// saat diunduh. Isi folder ini persis yang disalin pengguna ke root repo mereka.

import { all, get, run, nowIso } from '../db.js';
import { interviewTranscript } from './interview.js';

export const ALLOWED_FILES = [
  'docs/00-brief.md',
  'docs/01-stack.md',
  'docs/02-prd.md',
  'docs/03-tasks.md',
  'docs/04-audit.md',
  'docs/05-kickoff.md',
  'docs/06-design.md',
  'docs/07-lock.md',
  'docs/progress.md',
  'CLAUDE.md',
  'AGENTS.md'
];

const ALLOWED = new Set(ALLOWED_FILES);

export const isAllowedFile = (p) => ALLOWED.has(p);

export function readDoc(planId, path) {
  if (!ALLOWED.has(path)) throw new Error(`File tidak dikenal: ${path}`);
  return get('SELECT content FROM documents WHERE plan_id = ? AND path = ?', planId, path)?.content ?? '';
}

export function writeDoc(planId, path, content) {
  if (!ALLOWED.has(path)) throw new Error(`File tidak dikenal: ${path}`);
  run(
    `INSERT INTO documents (plan_id, path, content, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(plan_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    planId,
    path,
    String(content ?? ''),
    nowIso()
  );
}

export function listDocs(planId) {
  const rows = all('SELECT path, content, updated_at FROM documents WHERE plan_id = ?', planId);
  const order = new Map(ALLOWED_FILES.map((p, i) => [p, i]));
  return rows
    .filter((r) => ALLOWED.has(r.path) && r.content.trim())
    .map((r) => ({ path: r.path, size: Buffer.byteLength(r.content, 'utf8'), updatedAt: r.updated_at }))
    .sort((a, b) => (order.get(a.path) ?? 99) - (order.get(b.path) ?? 99));
}

/* ------------------------------------------------- bagian di dalam PRD */

// Tahap 4 sampai 7 menulis ke file PRD yang sama, masing-masing di dalam penanda
// komentarnya sendiri. Menjalankan ulang satu tahap hanya menimpa bagian itu.

const START = (s) => `<!-- rancang:${s} -->`;
const END = (s) => `<!-- /rancang:${s} -->`;

export function upsertSection(existing, section, content) {
  const block = `${START(section)}\n${String(content).trim()}\n${END(section)}`;
  const re = new RegExp(`${START(section)}[\\s\\S]*?${END(section)}`);
  if (re.test(existing)) return existing.replace(re, block);
  return existing ? `${existing.trimEnd()}\n\n${block}\n` : `# PRD\n\n${block}\n`;
}

export function readSection(existing, section) {
  const m = String(existing || '').match(new RegExp(`${START(section)}([\\s\\S]*?)${END(section)}`));
  return m ? m[1].trim() : '';
}

export const stripMarkers = (s) => String(s || '').replace(/<!-- \/?rancang:[a-z]+ -->\n?/g, '');

/* ------------------------------------------------------------- progress */

/** Turunkan checklist dari daftar task markdown. Deterministik, bukan hasil model. */
export function buildProgress(tasksMd) {
  const ids = [...String(tasksMd || '').matchAll(/^##\s+(T-\d+)\s*[—-]?\s*(.*)$/gm)];
  const lines = ids.map(([, id, title]) => `- [ ] ${id} ${title.trim()}`);
  return `# Progress\n\nCentang setelah acceptance criteria task terverifikasi.\n\n${
    lines.length ? lines.join('\n') : '- [ ] (daftar task belum terbaca, isi manual)'
  }\n`;
}

/** Susun ulang progress.md dari status task yang tersimpan di database. */
export function progressFromTasks(tasks) {
  const lines = tasks.map((t) => {
    const mark = t.status === 'done' ? 'x' : ' ';
    const suffix = t.status === 'failed' ? '  <!-- gagal -->' : t.status === 'doing' ? '  <!-- dikerjakan -->' : '';
    return `- [${mark}] ${t.code} ${t.title}${suffix}`;
  });
  return `# Progress\n\nCentang setelah acceptance criteria task terverifikasi.\nDisinkronkan otomatis dari Kanban dan CLI.\n\n${
    lines.length ? lines.join('\n') : '- [ ] (belum ada task)'
  }\n`;
}

/* -------------------------------------------------------------- konteks */

/**
 * Tab Konteks: bahan tambahan yang ikut dibaca model saat menyusun dan merevisi
 * dokumen. Dipisahkan dari transkrip interogasi supaya pengguna bisa mematikan
 * satu bahan tanpa kehilangan jawaban interogasinya.
 */
export function contextBlock(planId) {
  const items = all(
    'SELECT kind, title, body FROM context_items WHERE plan_id = ? AND enabled = 1 ORDER BY created_at',
    planId
  );
  if (!items.length) return '';
  const parts = items
    .filter((i) => i.body.trim())
    .map((i) => `### ${i.title || i.kind}\n${i.body.trim()}`);
  if (!parts.length) return '';
  return `KONTEKS TAMBAHAN DARI PENGGUNA:\n"""\n${parts.join('\n\n')}\n"""`;
}

/** Bahan yang dipakai fungsi first() di prompts.js. */
export function buildCtx(plan) {
  const history = all(
    "SELECT role, content FROM chat_messages WHERE plan_id = ? AND channel = 'interrogate' ORDER BY created_at",
    plan.id
  );

  // Mode form menyimpan jawaban di tabel sendiri, mode esai di chat_messages.
  // Keduanya diratakan jadi satu string `transcript` supaya prompt tahap 2 sampai
  // 10 tidak perlu tahu bedanya sama sekali.
  const chat = history
    .map((m) => `${m.role === 'user' ? 'PENGGUNA' : 'MODEL'}:\n${m.content}`)
    .join('\n\n---\n\n');

  let transcript = chat;
  if (plan.interview_mode === 'form') {
    const qa = interviewTranscript(plan.id);
    // Asumsi model tetap dibawa: itu yang menjelaskan celah yang sengaja diterima.
    transcript = [chat, qa].filter((s) => s.trim()).join('\n\n---\n\n');
  }

  return {
    idea: plan.idea,
    name: plan.name,
    // Stack yang sudah diputuskan pengguna. Jadi batasan keras di tahap 3, bukan
    // sekadar bahan pertimbangan.
    stackNote: plan.stack_note || '',
    transcript,
    brief: readDoc(plan.id, 'docs/00-brief.md'),
    stack: readDoc(plan.id, 'docs/01-stack.md'),
    prd: stripMarkers(readDoc(plan.id, 'docs/02-prd.md')),
    audit: readDoc(plan.id, 'docs/04-audit.md'),
    // Dibaca tahap Audit dan Aturan Agent: prompt desain ikut jadi bagian dari
    // paket yang diserahkan ke coding agent, jadi ia harus ikut diperiksa.
    design: readDoc(plan.id, 'docs/06-design.md'),
    tasks: readDoc(plan.id, 'docs/03-tasks.md')
  };
}
