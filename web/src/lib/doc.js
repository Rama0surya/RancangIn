// Pembantu dokumen sisi klien. Penanda bagiannya sama persis dengan yang ditulis
// server di pipeline/documents.js — tahap 4 sampai 7 berbagi satu berkas PRD.

const START = (s) => `<!-- rancang:${s} -->`;
const END = (s) => `<!-- /rancang:${s} -->`;

/**
 * Ambil isi satu bagian PRD di antara penanda komentarnya.
 *
 * Sengaja memakai indexOf, bukan RegExp yang dirakit dari template literal.
 * Versi sebelumnya menulis `[\s\S]` di dalam template literal — dan di sana
 * `\s` bukan escape yang sah, jadi JavaScript menciutkannya jadi `[sS]`.
 * Regexnya lalu hanya cocok dengan huruf s dan S, sehingga SELALU mengembalikan
 * string kosong dan tahap Fitur sampai Kontrak terlihat "belum dijalankan"
 * padahal dokumennya sudah tersimpan. Pemotongan lewat indeks tidak punya
 * lapisan escape sama sekali, jadi kesalahan itu tidak bisa terulang.
 */
export function extractSection(raw, section) {
  if (!section) return String(raw || '');

  const text = String(raw || '');
  const open = text.indexOf(START(section));
  if (open === -1) return '';

  const from = open + START(section).length;
  const close = text.indexOf(END(section), from);
  if (close === -1) return '';

  return text.slice(from, close).trim();
}

export const stripMarkers = (s) => String(s || '').replace(/<!-- \/?rancang:[a-z]+ -->\n?/g, '');

export const DOC_LABEL = {
  'docs/00-brief.md': 'Brief',
  'docs/01-stack.md': 'Keputusan teknis',
  'docs/02-prd.md': 'PRD',
  'docs/03-tasks.md': 'Daftar task',
  'docs/04-audit.md': 'Audit',
  'docs/05-kickoff.md': 'Prompt pembuka',
  'docs/06-design.md': 'Prompt desain UI',
  'docs/07-lock.md': 'Kontrak agent',
  'docs/08-rincian.md': 'Rincian fitur',
  'docs/tasks.json': 'Indeks task (mesin)',
  'docs/progress.md': 'Progress',
  'CLAUDE.md': 'Aturan agent',
  'AGENTS.md': 'Aturan agent (lintas alat)'
};

export const STATUS_LABEL = {
  todo: 'Belum jalan',
  draft: 'Draf, belum dikunci',
  locked: 'Terkunci'
};

export const TASK_STATUS = [
  { id: 'todo', label: 'Belum', hint: 'Menunggu dikerjakan' },
  { id: 'doing', label: 'Dikerjakan', hint: 'Sedang jalan' },
  { id: 'done', label: 'Selesai', hint: 'Acceptance criteria terverifikasi' },
  { id: 'failed', label: 'Gagal', hint: 'Perlu diulang' }
];

export const TASK_STATUS_LABEL = Object.fromEntries(TASK_STATUS.map((s) => [s.id, s.label]));
