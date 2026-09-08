// Pembantu dokumen sisi klien. Penanda bagiannya sama persis dengan yang ditulis
// server di pipeline/documents.js — tahap 4 sampai 7 berbagi satu berkas PRD.

const START = (s) => `<!-- rancang:${s} -->`;
const END = (s) => `<!-- /rancang:${s} -->`;

export function extractSection(raw, section) {
  if (!section) return String(raw || '');
  const re = new RegExp(`${START(section)}([\s\S]*?)${END(section)}`);
  const m = String(raw || '').match(re);
  return m ? m[1].trim() : '';
}

export const stripMarkers = (s) => String(s || '').replace(/<!-- \/?rancang:[a-z]+ -->\n?/g, '');

export const DOC_LABEL = {
  'docs/00-brief.md': 'Brief',
  'docs/01-stack.md': 'Keputusan teknis',
  'docs/02-prd.md': 'PRD',
  'docs/03-tasks.md': 'Daftar task',
  'docs/04-audit.md': 'Audit',
  'docs/05-kickoff.md': 'Prompt pembuka',
  'docs/progress.md': 'Progress',
  'CLAUDE.md': 'Aturan agent'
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
