// Dokumen milik sebuah plan: disimpan di tabel `documents`, diekspor jadi file
// saat diunduh. Isi folder ini persis yang disalin pengguna ke root repo mereka.

import { all, get, run, tx, newId, nowIso } from '../db.js';
import { interviewTranscript } from './interview.js';
import { dokumenDari, impactOfDocs } from './change.js';
import { markStale } from './change-store.js';

export const ALLOWED_FILES = [
  // Vonis kesiapan, disusun kode dari basis data — lihat status.js. Ditaruh
  // paling depan supaya ia berkas pertama yang terbaca di .zip.
  'docs/00-status.md',
  'docs/00-brief.md',
  'docs/01-stack.md',
  'docs/02-prd.md',
  'docs/03-tasks.md',
  'docs/04-audit.md',
  'docs/05-kickoff.md',
  'docs/06-design.md',
  'docs/07-lock.md',
  // Disusun kode dari basis data, bukan ditulis model — lihat breakdown.js.
  'docs/08-rincian.md',
  // Urutan pengerjaan dalam bentuk gelombang, jalur kritis, dan tonggak per fitur.
  // Disusun kode dari graf dependensi — lihat roadmap.js. Sebelumnya informasi ini
  // hanya hidup sebagai gambar di layar dan tidak pernah sampai ke coding agent.
  'docs/09-roadmap.md',
  'docs/tasks.json',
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

// Berapa versi yang disimpan per dokumen sebelum yang terlama dibuang.
// Cukup untuk menelusuri satu sesi kerja penuh; di atas itu nilainya kecil
// sementara ukurannya bertambah linear terhadap jumlah plan dikali jumlah berkas.
const MAX_VERSI = 30;

/**
 * Simpan dokumen, sekaligus catat keadaan barunya sebagai satu versi.
 *
 * `meta.source` menjawab "apa yang mengubah ini" — nama tahap, chat PRD, suntingan
 * manual, atau pemulihan. Tanpa itu riwayatnya cuma deretan waktu tanpa arti, dan
 * pertanyaan sebenarnya yang mau dijawab riwayat adalah "kenapa berubah", bukan
 * "kapan berubah".
 *
 * Penulisan yang isinya SAMA PERSIS dengan yang tersimpan tidak menghasilkan versi
 * baru. Ini bukan penghematan belaka: progress.md ditulis ulang setiap kali status
 * task disentuh, dan tanpa penjagaan ini riwayatnya penuh baris yang tidak
 * menunjukkan perubahan apa pun sehingga yang benar-benar berubah jadi tenggelam.
 */
export function writeDoc(planId, path, content, meta = {}) {
  if (!ALLOWED.has(path)) throw new Error(`File tidak dikenal: ${path}`);
  const isi = String(content ?? '');

  return tx(() => {
    const sebelum = get('SELECT content FROM documents WHERE plan_id = ? AND path = ?', planId, path)?.content;
    if (sebelum === isi) return false;

    run(
      `INSERT INTO documents (plan_id, path, content, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(plan_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
      planId,
      path,
      isi,
      nowIso()
    );

    // Dokumen yang dikosongkan tidak dicatat: yang menarik dari riwayat adalah isi,
    // dan baris kosong hanya menambah derau di daftar.
    if (isi.trim()) {
      run(
        `INSERT INTO document_versions (id, plan_id, path, content, source, model, bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        planId,
        path,
        isi,
        String(meta.source || '').slice(0, 60),
        String(meta.model || '').slice(0, 80),
        Buffer.byteLength(isi, 'utf8'),
        nowIso()
      );
      prunePlanVersions(planId, path);
    }
    return true;
  });
}

/** Buang versi terlama supaya satu dokumen tidak tumbuh tanpa batas. */
function prunePlanVersions(planId, path) {
  run(
    `DELETE FROM document_versions
      WHERE plan_id = ? AND path = ? AND id NOT IN (
        SELECT id FROM document_versions
         WHERE plan_id = ? AND path = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?
      )`,
    planId,
    path,
    planId,
    path,
    MAX_VERSI
  );
}

/** Daftar versi sebuah dokumen, terbaru dulu. Tanpa isi — daftarnya bisa panjang. */
export function listVersions(planId, path) {
  if (!ALLOWED.has(path)) throw new Error(`File tidak dikenal: ${path}`);
  return all(
    `SELECT id, source, model, bytes, created_at FROM document_versions
      WHERE plan_id = ? AND path = ? ORDER BY created_at DESC, rowid DESC`,
    planId,
    path
  ).map((r) => ({ id: r.id, source: r.source, model: r.model, bytes: r.bytes, createdAt: r.created_at }));
}

/** Satu versi beserta isinya. null kalau bukan milik plan ini. */
export function readVersion(planId, versionId) {
  const row = get(
    'SELECT id, path, content, source, model, bytes, created_at FROM document_versions WHERE id = ? AND plan_id = ?',
    versionId,
    planId
  );
  if (!row) return null;
  return {
    id: row.id,
    path: row.path,
    content: row.content,
    source: row.source,
    model: row.model,
    bytes: row.bytes,
    createdAt: row.created_at
  };
}

/**
 * Kembalikan dokumen ke isi sebuah versi.
 *
 * Tidak menghapus apa pun: keadaan sekarang sudah tercatat sebagai versi
 * tersendiri saat ia ditulis, dan pemulihan ini menambah versi baru lagi. Jadi
 * memulihkan versi yang salah pun masih bisa dibatalkan dengan memulihkan lagi.
 */
export function restoreVersion(planId, versionId) {
  const versi = readVersion(planId, versionId);
  if (!versi) return null;
  writeDoc(planId, versi.path, versi.content, { source: 'restore', model: versi.model });
  tandaiBasiSetelahSunting(planId, versi.path);
  return versi;
}

/**
 * Tandai tahap yang jadi basi setelah sebuah dokumen disunting DI LUAR pipeline.
 *
 * Sengaja TIDAK dipanggil dari dalam writeDoc(). Tahap yang menulis dokumennya
 * sendiri sudah punya pembukuannya sendiri di stages.js — memanggilnya di sana
 * membuat tiap tahap menandai dirinya basi tepat setelah selesai dijalankan.
 *
 * Yang memanggil ini hanya tiga jalur sunting manusia: tambalan dari tab Chat,
 * simpan di tab Dokumen, dan pemulihan versi lama.
 *
 * @param {string[]|null} sections bagian PRD yang berubah; null = seluruh bagian
 * @returns {string[]} tahap yang baru ditandai basi
 */
export function tandaiBasiSetelahSunting(planId, path, sections = null) {
  return markStale(planId, impactOfDocs(dokumenDari(path, sections)));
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
  // Pengganti WAJIB berupa fungsi, bukan string.
  //
  // String pengganti di String.replace menafsirkan $&, $', $`, $1..$99, dan $$.
  // Isi bagian ini datang dari model, dan model rutin menulis urutan itu tanpa
  // bermaksud apa-apa: regex nomor telepon `^\+[1-9][0-9]{7,14}$` yang ditutup
  // backtick markdown membentuk  $`  — yang artinya "seluruh teks SEBELUM yang
  // cocok". Terukur sekali di plan nyata: menjalankan ulang tahap Kontrak Teknis
  // menyisipkan salinan utuh bagian Fitur, Alur, dan Skema ke DALAM bagian
  // Kontrak, membengkakkan PRD dari 89.236 jadi 152.828 bita. Audit sesudahnya
  // membaca dua salinan yang saling bertentangan dan melaporkan temuan BLOCKER
  // baru yang sebenarnya tidak pernah ditulis siapa pun — jadi kerusakannya
  // tidak berhenti di ukuran berkas, ia membuat gerbang audit tidak bisa lewat.
  //
  // Bentuk fungsi memperlakukan `block` harfiah, apa pun isinya.
  if (re.test(existing)) return existing.replace(re, () => block);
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

  // Prinsip workspace ikut dibawa ke SETIAP tahap. Dibaca di sini, bukan di tiap
  // pemanggil, supaya tidak ada tahap yang bisa lupa membawanya.
  const ws = get('SELECT principles FROM workspaces WHERE id = ?', plan.workspace_id);

  // Hasil pindaian repo, kalau plan ini menyasar kode yang sudah ada. Alasan
  // penempatannya sama: satu tempat, tidak ada tahap yang bisa melewatkannya.
  let repo = null;
  try {
    repo = plan.repo_json ? JSON.parse(plan.repo_json) : null;
  } catch {
    repo = null; // kolom rusak diperlakukan sebagai plan greenfield
  }

  return {
    idea: plan.idea,
    name: plan.name,
    principles: (ws?.principles || '').trim(),
    repo,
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
