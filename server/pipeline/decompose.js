// Mengubah dokumen jadi data terstruktur: Fitur -> Sub-fitur -> Task.
//
// Catatan budget: tahap 4 (Fitur) dan tahap 9 (Task) SUDAH menghasilkan markdown
// dengan bentuk yang ketat, jadi keduanya diurai secara deterministik di sini —
// nol panggilan model, nol kredit. Hanya sub-fitur yang benar-benar butuh model,
// dan itu memakai tier "fast".

import { completeTier } from '../llm/router.js';
import { extractJsonArray } from '../llm/json.js';
import { readDoc, readSection } from './documents.js';

/* ------------------------------------------------------- pengurai umum */

// Model kadang menulis heading dalam bahasa Inggris meski prompt-nya berbahasa
// Indonesia. Tanpa alias, task tetap tersimpan tapi files/deps/acceptance-nya kosong —
// dan tidak ada yang bersuara. Nol kegagalan teramati sejauh ini; ini murah dan
// menghilangkan satu titik patah senyap.
const ALIAS = {
  Deskripsi: ['Deskripsi', 'Description'],
  'File yang disentuh': ['File yang disentuh', 'Files', 'Files touched'],
  'Bergantung pada': ['Bergantung pada', 'Depends on', 'Dependencies'],
  Baca: ['Baca', 'Read', 'Context'],
  Verifikasi: ['Verifikasi', 'Verify', 'Verification'],
  'Acceptance criteria': ['Acceptance criteria', 'Kriteria penerimaan'],
  Prioritas: ['Prioritas', 'Priority'],
  'Kemampuan konkret': ['Kemampuan konkret', 'Capabilities']
};

/** Pola label beserta alias-nya, siap dipakai di dalam regex. */
const polaLabel = (label) =>
  (ALIAS[label] || [label]).map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

/** Ambil nilai satu baris berlabel, misalnya "- **Prioritas:** MUST". */
function labelValue(block, label) {
  const re = new RegExp(`^\\s*[-*]?\\s*\\*\\*(?:${polaLabel(label)})\\s*:?\\*\\*\\s*:?\\s*(.*)$`, 'im');
  return (block.match(re)?.[1] || '').trim();
}

/** Ambil butir-butir di bawah sebuah label sampai label berikutnya. */
function labelList(block, label) {
  const re = new RegExp(`^\\s*[-*]?\\s*\\*\\*(?:${polaLabel(label)})\\s*:?\\*\\*\\s*:?\\s*(.*)$`, 'im');
  const m = block.match(re);
  if (!m) return [];

  const rest = block.slice(m.index + m[0].length);
  const items = [];

  // Nilai bisa ditulis inline di baris labelnya, dipisah koma.
  const inline = m[1].trim();
  if (inline && !/^[—-]$/.test(inline)) {
    for (const part of inline.split(/,(?![^(]*\))/)) {
      const v = part.trim().replace(/^[-*]\s*/, '');
      if (v && !/^[—-]$/.test(v)) items.push(v);
    }
  }

  for (const line of rest.split('\n')) {
    if (/^\s*[-*]?\s*\*\*[^*]+\*\*/.test(line)) break; // label berikutnya
    if (/^#{1,6}\s/.test(line)) break; // heading berikutnya
    const bullet = line.match(/^\s{1,}[-*]\s+(.*)$/) || line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet) {
      const v = bullet[1].trim();
      if (v && !/^[—-]$/.test(v)) items.push(v);
    }
  }

  return items;
}

const clean = (s) =>
  String(s || '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .trim();

/* ------------------------------------------------------------- fitur */

/**
 * Urai bagian Fitur dari PRD jadi daftar terstruktur.
 * Bentuk yang diharapkan berasal dari prompts.js tahap "features":
 *   ### <nama fitur>
 *   - **Prioritas:** MUST
 *   - **Kemampuan konkret:** ...
 *   - **Di luar cakupan fitur ini:** ...
 */
export function parseFeatures(prdMarkdown) {
  const section = readSection(prdMarkdown, 'features') || prdMarkdown || '';
  if (!section.trim()) return [];

  const chunks = section.split(/^###\s+/m).slice(1);
  const out = [];

  for (const chunk of chunks) {
    const nl = chunk.indexOf('\n');
    const title = clean(nl === -1 ? chunk : chunk.slice(0, nl));
    const body = nl === -1 ? '' : chunk.slice(nl + 1);

    // Bagian penutup "Fitur yang kupotong" bukan fitur yang akan dibangun.
    if (/^fitur yang (ku)?potong/i.test(title)) continue;
    if (!title) continue;

    const priorityRaw = labelValue(body, 'Prioritas').toUpperCase();
    const priority = /LATER|NANTI/.test(priorityRaw)
      ? 'LATER'
      : /SHOULD|SEBAIKNYA/.test(priorityRaw)
        ? 'SHOULD'
        : 'MUST';

    const abilities = labelList(body, 'Kemampuan konkret');
    const summary = abilities.length
      ? abilities.map((a) => `- ${a}`).join('\n')
      : clean(body.split('\n').find((l) => l.trim() && !l.trim().startsWith('-')) || '');

    out.push({ title, summary, priority, outOfScope: labelList(body, 'Di luar cakupan fitur ini') });
  }

  return out;
}

/* -------------------------------------------------------------- task */

/**
 * Urai docs/03-tasks.md jadi daftar task terstruktur.
 * Bentuk dari prompts.js tahap "tasks":
 *   ## T-01 — <judul>
 *   - **Deskripsi:** ...
 *   - **File yang disentuh:** ...
 *   - **Bergantung pada:** ...
 *   - **Baca:** ...
 *   - **Verifikasi:** ...
 *   - **Acceptance criteria:** ...
 */
export function parseTasks(tasksMarkdown) {
  const src = String(tasksMarkdown || '');
  if (!src.trim()) return [];

  const matches = [...src.matchAll(/^##\s+(T-\d+)\s*[—:-]?\s*(.*)$/gm)];
  const out = [];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const body = src.slice(m.index + m[0].length, i + 1 < matches.length ? matches[i + 1].index : undefined);

    const deps = labelList(body, 'Bergantung pada')
      .flatMap((d) => [...d.matchAll(/T-\d+/g)].map((x) => x[0]))
      .filter((d, idx, arr) => arr.indexOf(d) === idx);

    out.push({
      code: m[1],
      title: clean(m[2]) || m[1],
      description: labelValue(body, 'Deskripsi') || clean(body.split('\n').find((l) => l.trim()) || ''),
      files: labelList(body, 'File yang disentuh').map(clean),
      deps,
      // Dua field yang menentukan biaya konteks dan cara membuktikan pekerjaan.
      // "Baca" menggantikan perintah lama "baca seluruh docs/" — terukur 30 ribu
      // token per sesi; "Verifikasi" memberi agent satu perintah yang benar-benar
      // ada, bukan skrip karangan.
      read: labelList(body, 'Baca').map(clean).filter((v) => v && v !== '—'),
      verify: clean(labelValue(body, 'Verifikasi')),
      acceptance: labelList(body, 'Acceptance criteria').map(clean)
    });
  }

  return out;
}

// Kata yang muncul di hampir semua judul task sehingga tidak membedakan apa pun.
const STOPWORDS = new Set([
  'dan', 'atau', 'yang', 'untuk', 'dengan', 'dari', 'ke', 'di', 'pada', 'agar', 'saat',
  'the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'with', 'from',
  'setup', 'buat', 'bikin', 'tambah', 'tambahkan', 'implementasi', 'implementasikan',
  'project', 'proyek', 'aplikasi', 'sistem', 'data', 'fitur'
]);

const wordSet = (s) =>
  new Set(
    String(s || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
  );

/**
 * Cocokkan tiap task ke fitur berdasarkan kemiripan kata.
 *
 * Task yang tidak cukup mirip sengaja dibiarkan tanpa fitur, bukan dipaksa masuk
 * ke fitur terdekat. Ini penting: task infrastruktur seperti "Setup backend
 * project" memang tidak dimiliki fitur mana pun, dan menempelkannya ke fitur acak
 * membuat papan Kanban dan roadmap berbohong. Task tanpa fitur tetap muncul,
 * dikelompokkan terpisah di roadmap.
 */
export function matchTasksToFeatures(tasks, features) {
  const featureWords = features.map((f) => ({
    f,
    body: wordSet(`${f.title} ${f.summary}`),
    title: wordSet(f.title)
  }));

  return tasks.map((t) => {
    const titleWords = [...wordSet(t.title)];
    const descWords = [...wordSet(t.description)].filter((w) => !titleWords.includes(w));

    let best = null;
    let bestScore = 0;

    for (const { f, body, title } of featureWords) {
      const titleHits = titleWords.filter((w) => body.has(w));

      // Gerbang: JUDUL task harus menyentuh fitur. Deskripsi task panjang dan
      // penuh istilah umum, jadi kalau ia boleh menentukan sendiri, "Setup
      // backend project" bisa menempel ke fitur mana pun yang kebetulan
      // menyebut kata yang sama di ringkasannya.
      if (!titleHits.length) continue;

      const strong = titleHits.filter((w) => title.has(w)).length;
      const score = strong * 3 + (titleHits.length - strong) * 2 + descWords.filter((w) => body.has(w)).length;

      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }

    // Satu sentuhan judul yang lemah tanpa penguat lain belum cukup jadi bukti.
    return { ...t, featureTitle: bestScore >= 3 ? best.title : null };
  });
}

/* --------------------------------------------------- sub-fitur (model) */

const JSON_ONLY = `Keluarkan HANYA array JSON yang valid. Tanpa kalimat pembuka,
tanpa penutup, tanpa pagar kode markdown, tanpa komentar.`;

/**
 * Pecah satu fitur jadi sub-fitur. Ini satu-satunya bagian dekomposisi yang butuh
 * model, karena sub-fitur tidak ada di dokumen mana pun.
 */
export async function generateSubfeatures({ plan, feature, tasks = [], signal, userId }) {
  const prd = readDoc(plan.id, 'docs/02-prd.md');
  const brief = readDoc(plan.id, 'docs/00-brief.md');

  const system = `Kamu senior product engineer yang memecah satu fitur jadi sub-fitur
yang bisa dikerjakan terpisah. Bahasa Indonesia. Pembacanya mesin, bukan investor.

Aturan:
- 2 sampai 5 sub-fitur. Kalau fiturnya memang kecil, satu saja tidak apa-apa.
- Tiap sub-fitur adalah kemampuan yang bisa diverifikasi sendiri, bukan langkah teknis.
  Buruk : "bikin model database"
  Baik  : "pengguna bisa mengubah harga produk yang sudah ada"
- Jangan mengarang kemampuan yang tidak berakar di PRD.

Kalau DAFTAR TASK dikirim, kaitkan tiap task ke sub-fitur yang mewujudkannya,
lewat field "tasks" berisi kode task. Aturannya:
- Satu task hanya boleh muncul di SATU sub-fitur.
- Task yang tidak pas di sub-fitur mana pun jangan dipaksakan — biarkan saja
  tidak disebut. Task yang salah tempat membuat peta pekerjaan berbohong.
- Jangan mengarang kode task yang tidak ada di daftar.

Bentuk tiap elemen: {"title": "...", "summary": "...", "tasks": ["T-08", "T-09"]}

${JSON_ONLY}`;

  const user = `BRIEF:
"""
${brief.slice(0, 4000)}
"""

PRD:
"""
${prd.slice(0, 12000)}
"""

FITUR YANG DIPECAH:
Judul: ${feature.title}
Ringkasan:
${feature.summary}
${
    tasks.length
      ? `\nDAFTAR TASK milik fitur ini (kaitkan ke sub-fitur yang tepat):\n` +
        tasks.map((t) => `  ${t.code} — ${t.title}`).join('\n') +
        '\n'
      : ''
  }
Pecah fitur itu jadi sub-fitur.`;

  const { text, model } = await completeTier({
    tier: 'fast',
    system,
    messages: [{ role: 'user', content: user }],
    // Batas, bukan tagihan — lihat keterangan panjang di pipeline/interview.js.
    // Model reasoning memakai anggaran ini untuk berpikir DULU sebelum menulis.
    maxTokens: 8000,
    signal,
    purpose: 'decompose:subfeatures',
    planId: plan.id,
    userId
  });

  const items = extractJsonArray(text, 'subfeatures', 'subfitur', 'sub_features');

  // Kode task divalidasi di sini, bukan dipercaya apa adanya: hanya kode yang
  // benar-benar milik fitur ini yang diterima, dan satu task tidak boleh dipakai
  // dua kali. Model yang menyebut kode karangan atau memakai ulang satu task
  // menghasilkan peta pekerjaan yang tampak rapi sambil berbohong.
  const sah = new Set(tasks.map((t) => String(t.code).toUpperCase()));
  const terpakai = new Set();

  return {
    model,
    items: items
      .map((it) => ({
        title: clean(it.title || it.nama || it.name || ''),
        summary: clean(it.summary || it.ringkasan || it.description || ''),
        tasks: (Array.isArray(it.tasks) ? it.tasks : [])
          .map((c) => String(c).trim().toUpperCase())
          .filter((c) => {
            if (!sah.has(c) || terpakai.has(c)) return false;
            terpakai.add(c);
            return true;
          })
      }))
      .filter((it) => it.title)
      .slice(0, 8)
  };
}

/**
 * Buat task tambahan untuk satu fitur. Dipakai kalau pengguna ingin memperdalam
 * sebuah fitur di luar daftar task yang sudah diurai dari dokumen.
 */
export async function generateTasksForFeature({ plan, feature, taskLain = [], signal, userId }) {
  const prd = readDoc(plan.id, 'docs/02-prd.md');
  const stack = readDoc(plan.id, 'docs/01-stack.md');

  const system = `Kamu memecah satu fitur jadi task eksekusi untuk AI coding agent.
Bahasa Indonesia.

Aturan ukuran: satu task selesai dalam satu sesi agent dan satu commit. Kalau sebuah
task menyentuh lebih dari lima file, pecah lagi.

Acceptance criteria harus bisa dicek objektif.
  Buruk : "berfungsi dengan baik"
  Baik  : "POST /api/produk dengan body kosong mengembalikan 400 dan daftar field yang gagal"

WAJIB untuk tiap task:
- "verify": SATU perintah yang bisa diketik beserta keluaran yang diharapkan, mis.
  "npm test -- produk.test.ts -> 3 test lulus". Perintahnya HARUS salah satu yang
  sudah tertulis di KEPUTUSAN TEKNIS. Jangan mengarang skrip yang belum diputuskan.
  Tanpa ini, acceptance criteria-nya tidak punya cara dibuktikan.
- "read": bagian dokumen yang benar-benar dibutuhkan task INI saja, mis.
  "docs/02-prd.md §Skema Data (tabel produk), §Kontrak Teknis (POST /api/produk)".
  Sesempit mungkin: agent membaca persis ini dan tidak lebih. Menulis "seluruh PRD"
  membuang puluhan ribu token pada tiap task.

Bentuk tiap elemen:
{"title":"...","description":"...","files":["path/file.js"],"read":["..."],"verify":"...","acceptance":["..."],"deps":["T-03"]}

Jangan menulis field "code" — penomoran diatur sistem.

${JSON_ONLY}`;

  const user = `KEPUTUSAN TEKNIS:
"""
${stack.slice(0, 6000)}
"""

PRD:
"""
${prd.slice(0, 12000)}
"""

FITUR: ${feature.title}
${feature.summary}

${
    taskLain.length
      ? `TASK YANG SUDAH ADA di plan ini — jangan mengulanginya, dan PAKAI kodenya di
"deps" kalau task barumu memang harus menunggu salah satunya selesai:
${taskLain.map((t) => `  ${t.code} — ${t.title}${t.feature ? ` [${t.feature}]` : ''}`).join('\n')}

Dependensi lintas fitur itu wajar dan penting: penyiapan proyek, migrasi skema, dan
model data hampir selalu milik fitur lain. Tanpa dependensi itu, urutan pengerjaan
seluruh proyek tidak bisa dihitung siapa pun.`
      : ''
  }

Pecah fitur itu jadi task.`;

  const { text, model } = await completeTier({
    tier: 'fast',
    system,
    messages: [{ role: 'user', content: user }],
    // Batas, bukan tagihan — lihat keterangan panjang di pipeline/interview.js.
    maxTokens: 12000,
    signal,
    purpose: 'decompose:tasks',
    planId: plan.id,
    userId
  });

  return { model, items: normalizeFeatureTasks(extractJsonArray(text, 'tasks', 'task'), { taskLain }) };
}

/**
 * Bersihkan jawaban model jadi bentuk task yang sah.
 *
 * Dipisah dari pemanggilan model supaya bisa diuji tanpa jaringan — pola yang sama
 * dengan buildSuggestPrompt/normalizeSuggestion di suggest.js.
 */
export function normalizeFeatureTasks(items, { taskLain = [] } = {}) {
  const sahKode = new Set(taskLain.map((t) => String(t.code).toUpperCase()));

  return (Array.isArray(items) ? items : [])
    .map((it) => ({
      title: clean(it.title || it.judul || ''),
      description: clean(it.description || it.deskripsi || ''),
      files: Array.isArray(it.files) ? it.files.map(clean).filter(Boolean) : [],
      acceptance: Array.isArray(it.acceptance)
        ? it.acceptance.map(clean).filter(Boolean)
        : Array.isArray(it.acceptance_criteria)
          ? it.acceptance_criteria.map(clean).filter(Boolean)
          : [],
      // Dua field yang menentukan apakah sebuah task bisa dibuktikan selesai dan
      // berapa mahal konteksnya. Sebelumnya jalur ini tidak pernah memintanya, dan
      // terukur pada plan nyata: 0 dari 55 task punya verify, 0 punya read.
      read: Array.isArray(it.read) ? it.read.map(clean).filter(Boolean) : [],
      verify: clean(it.verify || it.verifikasi || ''),
      // Hanya kode task yang benar-benar ada yang diterima. Model yang mengarang
      // kode dependensi menghasilkan urutan yang tampak rapi sambil berbohong.
      deps: Array.isArray(it.deps)
        ? [...new Set(it.deps.map((d) => clean(d).toUpperCase()).filter((d) => sahKode.has(d)))]
        : []
    }))
    .filter((it) => it.title)
    .slice(0, 20);
}
