#!/usr/bin/env node
// Uji mandiri untuk bagian yang murni logika: tidak menyentuh jaringan, tidak
// memanggil model, tidak butuh server hidup. Jalankan: node scripts/selftest.mjs

import { extractJson, extractJsonArray } from '../server/llm/json.js';
import { parseSseStream } from '../server/lib/sse.js';
import {
  parseFeatures,
  parseTasks,
  matchTasksToFeatures,
  normalizeFeatureTasks
} from '../server/pipeline/decompose.js';
import { upsertSection, readSection, buildProgress, progressFromTasks } from '../server/pipeline/documents.js';
import { normalizeQuestions } from '../server/pipeline/interview.js';
import { extractSection as clientExtractSection } from '../web/src/lib/doc.js';
import { resolveChain, normalizePrefs } from '../server/llm/chain.js';
import { normalizeGraph, readyTasks } from '../server/pipeline/graph.js';
import { pickClientIp, pickSecure } from '../server/lib/net.js';
import { modelState } from '../web/src/components/model-health.js';
import { diffLines, ringkas } from '../web/src/lib/diff.js';
import { bentukEars, butirKemampuan, periksaEars, laporanEars } from '../server/pipeline/ears.js';
import { normalizeScan, dependencies, scripts, bahasa, layout, repoBlock, repoSummary } from '../server/pipeline/repo.js';
import {
  impactOf,
  impactOfDocs,
  dokumenDari,
  impactSummary,
  normalizeEntry,
  releasable,
  isApplied,
  URUTAN
} from '../server/pipeline/change.js';
import { buildBreakdown, buildTaskIndex, urutanAman } from '../server/pipeline/breakdown.js';
import {
  executionLayers,
  criticalPath,
  blockingWeight,
  crossFeatureEdges,
  featureMilestones,
  buildRoadmap,
  buildRoadmapDoc
} from '../server/pipeline/roadmap.js';
import { buildSuggestPrompt, nodeSebagaiTeks, normalizeSuggestion, ringkasPerubahan } from '../server/pipeline/suggest.js';
import { buildStatus, parseFindings, openDecisions } from '../server/pipeline/status.js';
import {
  crosscheck,
  laporanSilang,
  ruteDiPohon,
  ruteDiKontrak,
  ruteDiDaftarHalaman,
  berkasDiPohon,
  berkasDisebut,
  tabelDiSkema,
  rujukanKolom,
  normalRute
} from '../server/pipeline/crosscheck.js';

let pass = 0;
let fail = 0;

const eq = (a, b) =>
  JSON.stringify(a) === JSON.stringify(b) ? true : `dapat ${JSON.stringify(a)}, harusnya ${JSON.stringify(b)}`;

async function check(name, fn) {
  let result;
  try {
    result = await fn();
  } catch (err) {
    result = err.message;
  }
  if (result === true) {
    pass++;
    console.log(`  ok    ${name}`);
  } else {
    fail++;
    console.log(`  GAGAL ${name} — ${result}`);
  }
}

const head = (s) => console.log(`\n${s}`);

/* ------------------------------------------------------------ json.js */

head('ekstraksi JSON');
await check('objek polos', () => eq(extractJson('{"a":1}'), { a: 1 }));
await check('dibungkus fenced markdown', () => eq(extractJson('```json\n{"a":2}\n```'), { a: 2 }));
await check('ada prolog dan epilog', () =>
  eq(extractJson('Tentu! Ini hasilnya:\n```json\n{"a":3}\n```\nSemoga membantu.'), { a: 3 }));
await check('koma menggantung', () => eq(extractJson('{"a":4,}'), { a: 4 }));
await check('jawaban terpotong diselamatkan', () => eq(extractJson('{"a":5,"b":[1,2'), { a: 5, b: [1, 2] }));
await check('string berisi kurung tidak mengecoh', () =>
  eq(extractJson('{"a":"} bukan penutup {"}'), { a: '} bukan penutup {' }));
await check('escape di dalam string dihormati', () => {
  const src = JSON.stringify({ a: 'kutip " dan garis ' + String.fromCharCode(92) });
  return eq(extractJson('teks ' + src), JSON.parse(src));
});
await check('array tingkat atas', () => eq(extractJson('[1,2,3]'), [1, 2, 3]));
await check('array dibungkus objek', () => eq(extractJsonArray('{"features":[{"t":1}]}', 'features'), [{ t: 1 }]));
await check('array dibungkus kunci tak dikenal', () => eq(extractJsonArray('{"apapun":[7]}'), [7]));
await check('teks tanpa JSON melempar error', () => {
  try {
    extractJson('tidak ada json di sini');
    return 'seharusnya melempar';
  } catch {
    return true;
  }
});

/* ------------------------------------------------------------- sse.js */

head('parser SSE');

async function collect(chunks) {
  async function* source() {
    for (const c of chunks) yield Buffer.from(c, 'utf8');
  }
  const out = [];
  for await (const ev of parseSseStream(source())) out.push(ev);
  return out;
}

for (const [name, chunks, want] of [
  ['event tunggal', ['data: {"n":1}\n\n'], [{ n: 1 }]],
  ['beberapa event', ['data: {"n":1}\n\ndata: {"n":2}\n\n'], [{ n: 1 }, { n: 2 }]],
  ['[DONE] dilewati', ['data: {"n":1}\n\ndata: [DONE]\n\n'], [{ n: 1 }]],
  ['chunk terbelah di tengah', ['data: {"n":', '1}\n\n'], [{ n: 1 }]],
  ['CRLF', ['data: {"n":1}\r\n\r\n'], [{ n: 1 }]],
  ['baris komentar heartbeat', [': ping\n\ndata: {"n":1}\n\n'], [{ n: 1 }]],
  ['ekor tanpa baris kosong penutup', ['data: {"n":9}'], [{ n: 9 }]],
  ['JSON rusak dilewati', ['data: {rusak\n\ndata: {"n":2}\n\n'], [{ n: 2 }]]
]) {
  await check(name, async () => eq(await collect(chunks), want));
}

/* ------------------------------------------------------- bagian dokumen */

head('bagian di dalam PRD');

await check('sisip bagian baru', () => {
  const doc = upsertSection('', 'features', '## Fitur\nisi');
  return readSection(doc, 'features') === '## Fitur\nisi' ? true : `dapat ${JSON.stringify(doc)}`;
});

await check('menimpa bagian tanpa merusak tetangga', () => {
  let doc = upsertSection('', 'features', 'FITUR LAMA');
  doc = upsertSection(doc, 'schema', 'SKEMA');
  doc = upsertSection(doc, 'features', 'FITUR BARU');
  return readSection(doc, 'features') === 'FITUR BARU' && readSection(doc, 'schema') === 'SKEMA'
    ? true
    : `features=${readSection(doc, 'features')} schema=${readSection(doc, 'schema')}`;
});

// Isi bagian ditulis model, dan model rutin menulis urutan yang kebetulan punya
// arti khusus sebagai pola pengganti String.replace. Yang paling sering muncul:
// regex yang diakhiri "$" lalu ditutup backtick markdown -> membentuk  $`  yang
// berarti "seluruh teks sebelum yang cocok". Terukur sekali di plan nyata:
// PRD membengkak dari 89.236 jadi 152.828 bita, dan bagian Fitur, Alur, serta
// Skema muncul dua kali — satu salinan tersarang DI DALAM bagian Kontrak.
for (const [nama, racun] of [
  ['$` (regex ditutup backtick)', 'pola `^\\+[1-9][0-9]{7,14}$` lalu lanjut.'],
  ["$' (regex ditutup kutip)", "pola '^[a-z]+$' lalu lanjut."],
  ['$& (harga dan gabungan)', 'tulis $& di sini.'],
  ['$1 (rujukan grup)', 'ganti dengan $1 lalu $2.'],
  ['$$ (dua dolar)', 'biaya $$ per bulan.']
]) {
  await check(`isi bagian yang memuat ${nama} tidak merusak dokumen`, () => {
    const tetangga = 'FITUR ' + 'x'.repeat(120);
    let doc = upsertSection('', 'features', tetangga);
    doc = upsertSection(doc, 'contract', 'kontrak lama');
    doc = upsertSection(doc, 'contract', racun);

    const kontrak = readSection(doc, 'contract');
    const salinanTetangga = (doc.match(/FITUR x+/g) || []).length;

    if (salinanTetangga !== 1) return `bagian tetangga tersalin ${salinanTetangga} kali`;
    if (kontrak.includes('rancang:')) return 'penanda bagian lain bocor ke dalam contract';
    if (kontrak !== racun) return `isi berubah: ${JSON.stringify(kontrak)}`;
    if (readSection(doc, 'features') !== tetangga) return 'bagian features ikut berubah';
    return true;
  });
}

/* ------------------------------------- task hasil "perdalam satu fitur" */

head('task dari jalur per-fitur');

// Jalur ini dulu tidak pernah meminta verify maupun read, dan tiap panggilan cuma
// melihat satu fitur sehingga mustahil menghasilkan dependensi lintas fitur.
// Terukur pada plan nyata: 55 task, verify 0/55, read 0/55, sisi lintas fitur 0.
const TASK_LAIN = [
  { code: 'T-01', title: 'Setup proyek', feature: null },
  { code: 'T-02', title: 'Migrasi skema', feature: 'Janji Temu' }
];

await check('verify dan read ikut terbaca', () => {
  const [t] = normalizeFeatureTasks(
    [{ title: 'Query laporan', verify: 'php artisan test --filter=Laporan -> 3 lulus', read: ['docs/02-prd.md §Skema Data'] }],
    { taskLain: TASK_LAIN }
  );
  return t.verify && t.read.length === 1 ? true : JSON.stringify(t);
});

await check('verifikasi dalam bahasa Indonesia juga diterima', () => {
  const [t] = normalizeFeatureTasks([{ title: 'X', verifikasi: 'npm test' }], {});
  return t.verify === 'npm test' ? true : JSON.stringify(t);
});

await check('dependensi ke task fitur lain diterima', () => {
  const [t] = normalizeFeatureTasks([{ title: 'X', deps: ['T-02'] }], { taskLain: TASK_LAIN });
  return eq(t.deps, ['T-02']);
});

await check('dependensi yang dikarang dibuang', () => {
  const [t] = normalizeFeatureTasks([{ title: 'X', deps: ['T-99', 'T-01'] }], { taskLain: TASK_LAIN });
  return eq(t.deps, ['T-01']);
});

await check('dependensi kembar dibuang', () => {
  const [t] = normalizeFeatureTasks([{ title: 'X', deps: ['T-01', 't-01'] }], { taskLain: TASK_LAIN });
  return eq(t.deps, ['T-01']);
});

await check('task tanpa judul dibuang', () =>
  eq(normalizeFeatureTasks([{ title: '   ' }, { title: 'Sah' }], {}).map((t) => t.title), ['Sah']));

await check('field yang hilang jadi bentuk kosong, bukan undefined', () => {
  const [t] = normalizeFeatureTasks([{ title: 'X' }], {});
  return Array.isArray(t.read) && Array.isArray(t.deps) && t.verify === '' ? true : JSON.stringify(t);
});

await check('bukan array tidak melempar', () => eq(normalizeFeatureTasks(null, {}), []));

/* ------------------------------------------------------------- roadmap */

head('urutan pengerjaan dari graf dependensi');

// Dua fitur yang sama-sama MUST. Peta lama menaruh keduanya sebagai "Fase 1"
// berdampingan, seolah bisa dikerjakan bersamaan. Kenyataannya Laporan tidak bisa
// dimulai sebelum Janji selesai — dan itulah yang tidak bisa dikatakan pohon
// kepemilikan, berapa pun rapinya.
const RM_FITUR = [
  { id: 'f1', title: 'Janji Temu', priority: 'MUST' },
  { id: 'f2', title: 'Laporan Bulanan', priority: 'MUST' },
  { id: 'f3', title: 'Pengingat', priority: 'SHOULD' }
];
const RT = (code, deps, featureId, status = 'todo') => ({ code, title: code, deps, featureId, status });
const RM_TASK = [
  RT('T-01', [], null),
  RT('T-02', ['T-01'], null),
  RT('T-03', ['T-02'], 'f1'),
  RT('T-04', ['T-03'], 'f1'),
  RT('T-05', ['T-03'], 'f1'),
  RT('T-06', ['T-04', 'T-05'], 'f2'),
  RT('T-07', ['T-06'], 'f2'),
  RT('T-08', ['T-03'], 'f3')
];

await check('gelombang dihitung dari kedalaman dependensi', () => {
  const { waves } = executionLayers(RM_TASK);
  return eq(
    waves.map((w) => w.map((t) => t.code)),
    [['T-01'], ['T-02'], ['T-03'], ['T-04', 'T-05', 'T-08'], ['T-06'], ['T-07']]
  );
});

await check('task tanpa dependensi ada di gelombang pertama', () =>
  executionLayers(RM_TASK).level.get('T-01') === 0 ? true : 'T-01 bukan gelombang pertama');

await check('dependensi ke kode yang tidak ada diabaikan', () => {
  const { level } = executionLayers([RT('T-01', ['T-99'], null)]);
  return level.get('T-01') === 0 ? true : `dapat ${level.get('T-01')}`;
});

await check('siklus tidak membuat perhitungan menggantung', () => {
  const { waves } = executionLayers([RT('T-01', ['T-02'], null), RT('T-02', ['T-01'], null)]);
  return waves.flat().length === 2 ? true : 'task hilang saat ada siklus';
});

await check('jalur kritis adalah rantai terpanjang', () =>
  eq(criticalPath(RM_TASK), ['T-01', 'T-02', 'T-03', 'T-04', 'T-06', 'T-07']));

await check('bobot pemblokir dihitung transitif', () => {
  const b = blockingWeight(RM_TASK);
  return b.get('T-01') === 7 && b.get('T-03') === 5 && b.get('T-07') === 0
    ? true
    : `T-01=${b.get('T-01')} T-03=${b.get('T-03')} T-07=${b.get('T-07')}`;
});

await check('sisi lintas fitur dikenali terpisah', () => {
  const e = crossFeatureEdges(RM_TASK).map((x) => `${x.dari}->${x.ke}`);
  return e.includes('T-04->T-06') && e.includes('T-03->T-08') && !e.includes('T-03->T-04')
    ? true
    : `dapat ${e.join(' ')}`;
});

await check('tonggak fitur memakai nomor gelombang, bukan tanggal', () => {
  const m = featureMilestones({ features: RM_FITUR, tasks: RM_TASK });
  const janji = m.find((x) => x.featureId === 'f1');
  const laporan = m.find((x) => x.featureId === 'f2');
  return janji.mulai === 3 && janji.selesai === 4 && laporan.mulai === 5 && laporan.selesai === 6
    ? true
    : `janji ${janji.mulai}-${janji.selesai}, laporan ${laporan.mulai}-${laporan.selesai}`;
});

await check('fitur yang menunggu fitur lain disebut namanya', () => {
  const m = featureMilestones({ features: RM_FITUR, tasks: RM_TASK });
  return eq(m.find((x) => x.featureId === 'f2').tertahanOleh, ['Janji Temu']);
});

await check('dua fitur MUST bisa punya gelombang mulai yang berbeda', () => {
  const m = featureMilestones({ features: RM_FITUR, tasks: RM_TASK });
  const must = m.filter((x) => x.priority === 'MUST').map((x) => x.mulai);
  return new Set(must).size > 1 ? true : 'kedua fitur MUST dianggap mulai bersamaan';
});

await check('siap dikerjakan hanya yang seluruh dependensinya selesai', () => {
  const r = buildRoadmap({
    features: RM_FITUR,
    tasks: [RT('T-01', [], null, 'done'), RT('T-02', ['T-01'], null), RT('T-03', ['T-02'], null)]
  });
  return eq(r.siap.map((t) => t.code), ['T-02']);
});

await check('task tertahan menyebut apa yang ditunggunya', () => {
  const r = buildRoadmap({ features: RM_FITUR, tasks: RM_TASK });
  return eq(r.tertahan.find((x) => x.code === 'T-06')?.menunggu, ['T-04', 'T-05']);
});

await check('dokumen roadmap memuat gelombang, jalur kritis, dan tonggak', () => {
  const md = buildRoadmapDoc({ plan: { name: 'Uji' }, features: RM_FITUR, tasks: RM_TASK });
  return /## Gelombang/.test(md) && /## Jalur kritis/.test(md) && /Kapan tiap fitur jadi utuh/.test(md)
    ? true
    : md.slice(0, 200);
});

await check('dokumen roadmap menolak mengarang satuan waktu', () => {
  const md = buildRoadmapDoc({ plan: { name: 'Uji' }, features: RM_FITUR, tasks: RM_TASK });
  return /\d+\s*(hari|minggu|bulan|jam)/i.test(md) ? 'dokumen menyebut satuan waktu' : true;
});

await check('dokumen roadmap menyebut dependensi lintas fitur', () => {
  const md = buildRoadmapDoc({ plan: { name: 'Uji' }, features: RM_FITUR, tasks: RM_TASK });
  return /Dependensi lintas fitur/.test(md) && /`T-06` menunggu `T-04`/.test(md) ? true : 'tidak disebut';
});

await check('plan tanpa task menghasilkan dokumen yang jujur, bukan kosong', () => {
  const md = buildRoadmapDoc({ plan: { name: 'Uji' }, features: RM_FITUR, tasks: [] });
  return /Belum ada task/.test(md) ? true : md.slice(0, 120);
});

// urutanAman() adalah topological sort, BUKAN pengelompokan per gelombang: dalam
// satu putaran ia boleh mengeluarkan task yang baru jadi siap karena task sebelumnya
// di putaran yang sama. Jadi nomor gelombang boleh turun di tengah daftar, dan itu
// benar. Yang harus dijamin kedua fungsi ini cuma satu hal, dan inilah yang diuji.
await check('gelombang dan urutanAman sama-sama menaruh dependensi lebih dulu', () => {
  const { level } = executionLayers(RM_TASK);
  const posisi = new Map(urutanAman(RM_TASK).map((c, i) => [c, i]));
  for (const t of RM_TASK) {
    for (const d of t.deps) {
      if (posisi.get(d) >= posisi.get(t.code)) return `${d} keluar sesudah ${t.code} di urutanAman`;
      if (level.get(d) >= level.get(t.code)) return `${d} segelombang atau sesudah ${t.code}`;
    }
  }
  return true;
});

/* -------------------------------------------------- pemeriksaan silang */

head('pemeriksaan silang antar bagian');

// Satu PRD kecil yang sengaja memuat empat cacat nyata sekaligus empat jebakan
// yang BUKAN cacat. Yang kedua sama pentingnya: laporan yang memuat temuan palsu
// mengajari model bahwa daftar ini boleh tidak dipercaya.
const SILANG_FLOWS = `## Alur Pengguna

### Alur: Pesanan
1. Kasir membuka /pesanan lalu menekan Simpan.

## Daftar Halaman

| Halaman | Rute | Siapa yang boleh akses | Muncul di alur mana |
|---|---|---|---|
| Pesanan | \`GET /pesanan\` | kasir | 1 Pesanan |
| Laporan | \`GET /laporan\` | pemilik | — |
| Tanpa Akses | tanpa rute — dirender dari \`resources/views/errors/403.blade.php\` | semua | 1 Pesanan |

## Struktur Folder

\`\`\`
toko/
├── app/
│   ├── PesananController.php        # GET /pesanan, POST /pesanan
│   └── LaporanController.php        # GET /laporan
├── resources/views/errors/
│   └── 403.blade.php
└── public/
    └── offline.html
\`\`\`
`;

const SILANG_SCHEMA = `## Skema Data

### pesanan

| Kolom | Tipe | Nullable | Default | Keterangan |
|---|---|---|---|---|
| \`id\` | bigint | tidak | — | kunci |
| \`total\` | int | tidak | 0 | jumlah |

### Relasi
- tidak ada.
`;

const SILANG_CONTRACT = `## Kontrak Teknis

### Endpoint

| Method | Path | Input | Output sukses | Error case |
|---|---|---|---|---|
| GET | \`/pesanan\` | — | HTML | — |
| POST | \`/pesanan\` | body | 302 | VALIDATION_FAILED |
| GET | \`/laporan\` | — | HTML | — |
| GET | \`/struk\` | — | HTML | — |
| GET | \`/offline.html\` | — | statis | — |

Kolom yang dipakai: \`pesanan.total\` dan \`pesanan.diskon\`.
Berkas pendukung: \`app/StrukService.php\`.
Relasi yang sengaja tidak ada: \`pesanan.kasir_id\`.
Pola penamaan migrasi: \`database/migrations/YYYY_MM_DD_HHMMSS_aksi.php\`.
`;

let SILANG = upsertSection('', 'flows', SILANG_FLOWS);
SILANG = upsertSection(SILANG, 'schema', SILANG_SCHEMA);
SILANG = upsertSection(SILANG, 'contract', SILANG_CONTRACT);

const SILANG_STACK = `# Keputusan Teknis

## Hal yang sengaja tidak dipakai
- \`whatsapp-web.js\` — melanggar ToS.
`;

const temuanSilang = () => crosscheck({ prd: SILANG, stack: SILANG_STACK });
const idTemuan = () => temuanSilang().temuan.map((t) => t.id).sort();
const butirDari = (id) => temuanSilang().temuan.find((t) => t.id === id)?.butir || [];

await check('rute di pohon terbaca beserta metodenya', () =>
  eq([...ruteDiPohon(SILANG)].sort(), ['GET /laporan', 'GET /pesanan', 'POST /pesanan']));

await check('rute di tabel Endpoint terbaca', () =>
  eq([...ruteDiKontrak(SILANG)].sort(), ['GET /laporan', 'GET /offline.html', 'GET /pesanan', 'GET /struk', 'POST /pesanan']));

await check('halaman "tanpa rute" tidak dianggap punya rute', () =>
  eq([...ruteDiDaftarHalaman(SILANG)].sort(), ['GET /laporan', 'GET /pesanan']));

await check('nama parameter rute dinetralkan sebelum dibandingkan', () =>
  eq(normalRute('get', '/janji/{appointment}/ubah'), normalRute('GET', '/janji/{id}/ubah')));

await check('endpoint tanpa berkas penanganan terdeteksi', () =>
  eq(butirDari('endpoint-tanpa-berkas'), ['GET /struk']));

await check('berkas statis tidak dituntut punya controller', () =>
  butirDari('endpoint-tanpa-berkas').includes('GET /offline.html')
    ? 'GET /offline.html seharusnya tidak dilaporkan'
    : true);

await check('berkas disebut tapi tak digambar terdeteksi', () =>
  eq(butirDari('berkas-disebut-tak-digambar'), ['app/StrukService.php']));

await check('pola penamaan berkas tidak dianggap berkas', () =>
  butirDari('berkas-disebut-tak-digambar').some((b) => /YYYY/.test(b))
    ? 'pola penamaan ikut dilaporkan'
    : true);

await check('berkas di bagian "sengaja tidak dipakai" tidak dilaporkan', () =>
  butirDari('berkas-disebut-tak-digambar').some((b) => /whatsapp-web/.test(b))
    ? 'berkas yang sengaja ditolak ikut dilaporkan'
    : true);

await check('berkas yang hanya disebut di baris "tanpa rute" tidak dilaporkan', () =>
  butirDari('berkas-disebut-tak-digambar').some((b) => /403\.blade/.test(b))
    ? '403.blade.php ikut dilaporkan padahal ada di pohon'
    : true);

await check('kolom yang tidak ada di Skema Data terdeteksi', () =>
  eq(butirDari('kolom-tak-dikenal'), ['pesanan.diskon']));

await check('kolom yang sengaja tidak ada tidak dilaporkan', () =>
  butirDari('kolom-tak-dikenal').includes('pesanan.kasir_id')
    ? 'rujukan bertanda "sengaja tidak ada" ikut dilaporkan'
    : true);

await check('halaman tanpa alur terdeteksi', () =>
  eq(butirDari('halaman-tanpa-alur'), ['Laporan']));

await check('tabel dan kolom Skema Data terbaca', () => {
  const t = tabelDiSkema(SILANG);
  return t.size === 1 && t.get('pesanan')?.has('total') ? true : `dapat ${[...t.keys()]}`;
});

await check('rujukan yang sebenarnya nama berkas tidak dianggap kolom', () =>
  [...rujukanKolom('teks `public/sw.js` dan `caches.delete(1)` di sini').keys()].length === 0
    ? true
    : `dapat ${[...rujukanKolom('teks `public/sw.js` dan `caches.delete(1)` di sini').keys()]}`);

await check('dokumen yang bersih menghasilkan laporan "tidak ada selisih"', () => {
  let bersih = upsertSection('', 'flows', SILANG_FLOWS.replace('| Laporan | `GET /laporan` | pemilik | — |', '| Laporan | `GET /laporan` | pemilik | 1 Pesanan |'));
  bersih = upsertSection(bersih, 'schema', SILANG_SCHEMA);
  bersih = upsertSection(
    bersih,
    'contract',
    SILANG_CONTRACT.replace('| GET | `/struk` | — | HTML | — |\n', '')
      .replace(' dan `pesanan.diskon`', '')
      .replace('Berkas pendukung: `app/StrukService.php`.\n', '')
  );
  const r = crosscheck({ prd: bersih, stack: SILANG_STACK });
  return r.temuan.length === 0
    ? /Tidak ada selisih/.test(laporanSilang({ prd: bersih, stack: SILANG_STACK }))
      ? true
      : 'laporan tidak menyatakan bersih'
    : `masih ada temuan: ${r.temuan.map((t) => t.id).join(', ')}`;
});

await check('laporan menyuruh model menilai, bukan menghitung ulang', () => {
  const l = laporanSilang({ prd: SILANG, stack: SILANG_STACK });
  return /sudah dihitung/.test(l) && /JANGAN hitung ulang/.test(l) ? true : `dapat: ${l.slice(0, 120)}`;
});

await check('dokumen kosong tidak melempar dan tidak mengarang laporan', () =>
  laporanSilang({ prd: '', stack: '' }) === '' ? true : 'dokumen kosong menghasilkan laporan');

await check('id temuan stabil supaya bisa dibandingkan antar ronde', () =>
  eq(idTemuan(), idTemuan()));

// Kegagalan senyap yang sempat lolos ke produksi: buildCtx() menjalankan
// stripMarkers() sebelum mengirim PRD ke prompt, jadi penanda <!-- rancang:contract -->
// hilang. Seluruh pemeriksaan lalu membalas kosong TANPA error, dan tahap Audit
// menulis "blok PEMERIKSAAN SILANG tidak dikirim" padahal laporannya tersusun benar
// di sisi lain. Kekosongan yang terbaca sebagai "tidak ada selisih" adalah kebalikan
// dari kebenarannya, jadi bentuk tanpa penanda wajib tetap bekerja.
const TANPA_PENANDA = SILANG.replace(/<!-- \/?rancang:[a-z]+ -->\n?/g, '');

await check('PRD tanpa penanda bagian tetap terbaca', () => {
  const r = crosscheck({ prd: TANPA_PENANDA, stack: SILANG_STACK });
  return r.ringkas.ruteKontrak > 0 && r.ringkas.tabel > 0
    ? true
    : `endpoint=${r.ringkas.ruteKontrak} tabel=${r.ringkas.tabel}`;
});

await check('temuan yang sama tetap ditemukan tanpa penanda', () => {
  const dengan = crosscheck({ prd: SILANG, stack: SILANG_STACK }).temuan.map((t) => t.id).sort();
  const tanpa = crosscheck({ prd: TANPA_PENANDA, stack: SILANG_STACK }).temuan.map((t) => t.id).sort();
  return eq(tanpa, dengan);
});

await check('laporan tidak diam-diam kosong saat penanda hilang', () =>
  laporanSilang({ prd: TANPA_PENANDA, stack: SILANG_STACK }).trim() ? true : 'laporan kosong');

/* ------------------------------------------------------ pengurai fitur */

head('pengurai fitur dari PRD');

const PRD = upsertSection(
  '',
  'features',
  `## Fitur

### Manajemen Produk
- **Prioritas:** MUST
- **Kemampuan konkret:**
  - pengguna bisa menambah produk dengan nama, harga, stok, dan satu gambar
  - pengguna bisa mengubah harga produk yang sudah ada
- **Di luar cakupan fitur ini:**
  - impor massal dari CSV

### Laporan Harian
- **Prioritas:** SHOULD
- **Kemampuan konkret:**
  - kasir bisa melihat total penjualan hari ini
- **Di luar cakupan fitur ini:**
  - ekspor PDF

### Fitur yang kupotong
- Program loyalitas, karena melanggar non-goals.`
);

const features = parseFeatures(PRD);

await check('jumlah fitur benar, bagian "kupotong" dibuang', () =>
  features.length === 2 ? true : `dapat ${features.length} fitur: ${features.map((f) => f.title).join(', ')}`);
await check('judul terbaca', () => eq(features.map((f) => f.title), ['Manajemen Produk', 'Laporan Harian']));
await check('prioritas terbaca', () => eq(features.map((f) => f.priority), ['MUST', 'SHOULD']));
await check('kemampuan konkret jadi ringkasan', () =>
  features[0].summary.includes('menambah produk') && features[0].summary.includes('mengubah harga')
    ? true
    : `dapat ${JSON.stringify(features[0].summary)}`);
await check('di luar cakupan terbaca', () => eq(features[0].outOfScope, ['impor massal dari CSV']));

/* ------------------------------------------------------- pengurai task */

head('pengurai task dari markdown');

const TASKS_MD = `# Task

## T-01 — Setup proyek dan skema database
- **Deskripsi:** Menyiapkan struktur folder dan migrasi awal.
- **File yang disentuh:** package.json, server/db.js
- **Bergantung pada:** —
- **Acceptance criteria:**
  - perintah npm start menyalakan server di port 3000
  - tabel produk ada setelah migrasi dijalankan

## T-02 — Endpoint tambah produk
- **Deskripsi:** Membuat POST /api/produk.
- **File yang disentuh:**
  - server/routes/produk.js
  - server/db.js
- **Bergantung pada:** T-01
- **Acceptance criteria:**
  - POST /api/produk dengan body kosong mengembalikan 400
`;

const tasks = parseTasks(TASKS_MD);

await check('dua task terbaca', () => (tasks.length === 2 ? true : `dapat ${tasks.length}`));
await check('kode dan judul', () =>
  eq(tasks.map((t) => [t.code, t.title]), [
    ['T-01', 'Setup proyek dan skema database'],
    ['T-02', 'Endpoint tambah produk']
  ]));
await check('deskripsi terbaca', () =>
  tasks[0].description === 'Menyiapkan struktur folder dan migrasi awal.' ? true : `dapat ${tasks[0].description}`);
await check('file inline dipisah koma', () => eq(tasks[0].files, ['package.json', 'server/db.js']));
await check('file sebagai butir daftar', () => eq(tasks[1].files, ['server/routes/produk.js', 'server/db.js']));
await check('dependensi kosong jadi array kosong', () => eq(tasks[0].deps, []));
await check('dependensi terbaca', () => eq(tasks[1].deps, ['T-01']));
await check('acceptance criteria terbaca', () => (tasks[0].acceptance.length === 2 ? true : `dapat ${tasks[0].acceptance.length}`));
await check('acceptance tidak bocor ke task berikutnya', () =>
  tasks[1].acceptance.length === 1 ? true : `dapat ${JSON.stringify(tasks[1].acceptance)}`);

await check('task dicocokkan ke fitur yang tepat', () => {
  const matched = matchTasksToFeatures(
    [{ code: 'T-02', title: 'Endpoint tambah produk', description: 'Membuat POST /api/produk.' }],
    features
  );
  return matched[0].featureTitle === 'Manajemen Produk' ? true : `dapat ${matched[0].featureTitle}`;
});

// Task infrastruktur tidak dimiliki fitur mana pun. Memaksanya masuk ke fitur
// terdekat membuat papan Kanban dan roadmap menampilkan kaitan yang tidak benar.
await check('task infrastruktur tidak dipaksa masuk fitur', () => {
  const matched = matchTasksToFeatures(
    [
      { code: 'T-01', title: 'Setup backend project dengan Express dan PostgreSQL', description: 'Menyiapkan struktur folder.' },
      { code: 'T-09', title: 'Setup frontend project dengan React dan Vite', description: 'Inisialisasi aplikasi.' }
    ],
    features
  );
  const attached = matched.filter((t) => t.featureTitle);
  return attached.length === 0 ? true : `tertaut ke ${attached.map((t) => t.featureTitle).join(', ')}`;
});

await check('satu kata umum yang kebetulan sama tidak cukup', () => {
  const matched = matchTasksToFeatures(
    [{ code: 'T-20', title: 'Konfigurasi CI dan deployment', description: 'Pipeline build harian.' }],
    features
  );
  return matched[0].featureTitle === null ? true : `dapat ${matched[0].featureTitle}`;
});

/* ---------------------------------------------------------- progress.md */

head('progress.md');

await check('checklist dibuat dari markdown task', () => {
  const p = buildProgress(TASKS_MD);
  return p.includes('- [ ] T-01 Setup proyek') && p.includes('- [ ] T-02 Endpoint') ? true : p;
});

await check('checklist mengikuti status di database', () => {
  const p = progressFromTasks([
    { code: 'T-01', title: 'Setup', status: 'done' },
    { code: 'T-02', title: 'Endpoint', status: 'doing' },
    { code: 'T-03', title: 'Gagal', status: 'failed' }
  ]);
  return p.includes('- [x] T-01') && p.includes('dikerjakan') && p.includes('gagal') ? true : p;
});

/* ------------------------------------------- pertanyaan interogasi form */

head('pengurai pertanyaan interogasi');

const q = (o) => ({ question: 'Pertanyaan?', kind: 'text', options: [], required: true, ...o });

await check('bentuk tak dikenal jadi teks terbuka', () =>
  eq(normalizeQuestions([q({ kind: 'dropdown', options: ['a', 'b'] })])[0].kind, 'text'));

// Pilihan tanpa opsi tidak bisa diklik sama sekali, jadi diturunkan jadi isian teks
// daripada merender kotak kosong.
await check('pilihan tanpa opsi diturunkan jadi teks', () =>
  eq(normalizeQuestions([q({ kind: 'single', options: [] })])[0].kind, 'text'));

await check('opsi pada pertanyaan terbuka dibuang', () =>
  eq(normalizeQuestions([q({ kind: 'text', options: ['a', 'b'] })])[0].options, []));

// Antarmuka sudah menyediakan kolom "Lainnya"; kalau model menuliskannya juga,
// pengguna melihat dua jalan untuk hal yang sama.
await check('opsi "Lainnya" dari model dibuang', () =>
  eq(normalizeQuestions([q({ kind: 'single', options: ['Ya', 'Lainnya', 'Tidak'] })])[0].options, ['Ya', 'Tidak']));

await check('pertanyaan kosong dibuang', () =>
  eq(normalizeQuestions([q({ question: '   ' }), q({ question: 'Nyata?' })]).length, 1));

await check('putaran 1: tepat 5 wajib', () =>
  eq(normalizeQuestions(Array.from({ length: 9 }, () => q({})), 1).filter((x) => x.required).length, 5));

// Kelebihan pertanyaan wajib tetap berguna, hanya tidak boleh menghalangi.
await check('putaran 1: kelebihan wajib diturunkan jadi opsional', () =>
  eq(normalizeQuestions(Array.from({ length: 9 }, () => q({})), 1).filter((x) => !x.required).length, 4));

// Terukur di lapangan: pada putaran susulan model pernah mengembalikan 5 pertanyaan
// padahal diminta maksimal 4. Batasnya ditegakkan kode, bukan kepatuhan model.
await check('putaran susulan: maksimal 4 dan semuanya wajib', () => {
  const out = normalizeQuestions(Array.from({ length: 8 }, () => q({})), 2);
  return out.length === 4 && out.every((x) => x.required) ? true : `dapat ${out.length} pertanyaan`;
});

/* --------------------------------------------- anggaran pertanyaan total */

// Batas per putaran dan plafon keseluruhan berlaku dua-duanya; yang lebih ketat
// yang menang. Tanpa ini, interogasi yang dalam bisa terus menambah 4 pertanyaan
// tiap putaran tanpa ujung.

await check('sisa jatah memotong lebih ketat daripada batas putaran', () => {
  const out = normalizeQuestions(Array.from({ length: 8 }, () => q({})), 2, 2);
  return out.length === 2 ? true : `dapat ${out.length} pertanyaan`;
});

await check('jatah habis berarti tidak ada pertanyaan baru', () =>
  eq(normalizeQuestions(Array.from({ length: 8 }, () => q({})), 2, 0).length, 0));

await check('jatah sempit di putaran 1 memangkas wajib lebih dulu', () => {
  const out = normalizeQuestions(Array.from({ length: 9 }, () => q({})), 1, 3);
  return out.length === 3 && out.every((x) => x.required) ? true : `dapat ${out.length}`;
});

// Saran adalah jawaban yang dipakai kalau pertanyaannya dilewati. Tanpa pemetaan
// ini, melewati pertanyaan kembali meninggalkan lubang di transkrip.
await check('saran model ikut terbaca', () =>
  eq(normalizeQuestions([q({ suggestion: 'Anak kos di kota besar' })])[0].suggestion, 'Anak kos di kota besar'));

await check('pertanyaan tanpa saran tetap sah', () =>
  eq(normalizeQuestions([q({})])[0].suggestion, ''));

/* ------------------------------------- pembacaan bagian di sisi KLIEN */

// Server menulis bagian PRD (documents.js) dan klien membacanya (web/src/lib/doc.js).
// Keduanya implementasi terpisah dari aturan yang sama, dan dulu hanya sisi server
// yang diuji — akibatnya pengurai klien pernah rusak diam-diam berbulan tanpa
// ketahuan: `[\s\S]` ditulis di dalam template literal menciut jadi `[sS]`,
// sehingga tahap Fitur sampai Kontrak selalu terlihat "belum dijalankan" padahal
// dokumennya sudah tersimpan. Uji di bawah menjaga kedua sisi tetap sepakat.

head('pembacaan bagian PRD di sisi klien');

const CLIENT_ISI = ['## Fitur', '', '### Input Pesanan', '- Prioritas: MUST'].join('\n');
const clientDoc = upsertSection('', 'features', CLIENT_ISI);

await check('klien membaca bagian yang ditulis server', () =>
  eq(clientExtractSection(clientDoc, 'features'), CLIENT_ISI));

await check('klien dan server membaca isi yang sama persis', () =>
  eq(clientExtractSection(clientDoc, 'features'), readSection(clientDoc, 'features')));

await check('bagian yang belum ada mengembalikan kosong', () =>
  eq(clientExtractSection(clientDoc, 'schema'), ''));

await check('tanpa nama bagian mengembalikan dokumen utuh', () =>
  eq(clientExtractSection('apa adanya', ''), 'apa adanya'));

// Beberapa bagian dalam satu berkas: pembacaan tidak boleh melebar ke tetangga.
await check('bagian bertetangga tidak saling tercampur', () => {
  let d = upsertSection('', 'features', 'ISI FITUR');
  d = upsertSection(d, 'schema', 'ISI SKEMA');
  return clientExtractSection(d, 'features') === 'ISI FITUR' && clientExtractSection(d, 'schema') === 'ISI SKEMA'
    ? true
    : `features=${clientExtractSection(d, 'features')} schema=${clientExtractSection(d, 'schema')}`;
});

// Isi PRD nyata penuh tanda baca dan baris baru — bukan cuma huruf.
await check('isi dengan tanda baca dan baris baru terbaca utuh', () => {
  const isi = ['Baris 1: 100% (a-b) [c] {d}', '', 'Baris 2 — tanda pisah.'].join('\n');
  return eq(clientExtractSection(upsertSection('', 'flows', isi), 'flows'), isi);
});

/* ------------------------------------------------- graf dependensi task */

// Urutan eksekusi seluruh implementasi ditentukan di sini. Satu sisi yang salah arah
// berarti coding agent membangun endpoint sebelum tabelnya ada.

head('graf dependensi task');

const T = (code, deps = [], extra = {}) => ({ code, title: code, deps, ...extra });
const kode = (r) => r.tasks.map((t) => t.code);

await check('tanpa dependensi, urutan dokumen dipertahankan', () =>
  eq(kode(normalizeGraph([T('T-01'), T('T-02'), T('T-03')])), ['T-01', 'T-02', 'T-03']));

await check('dependensi selalu keluar lebih dulu', () =>
  eq(kode(normalizeGraph([T('T-01', ['T-02']), T('T-02')])), ['T-02', 'T-01']));

await check('rujukan ke task yang tidak ada dibuang', () => {
  const r = normalizeGraph([T('T-01', ['T-99'])]);
  return r.tasks[0].deps.length === 0 && r.warnings.length === 1 ? true : JSON.stringify(r);
});

await check('dependensi ke diri sendiri dibuang', () =>
  eq(normalizeGraph([T('T-01', ['T-01'])]).tasks[0].deps, []));

// Siklus bukan sekadar tidak rapi: tanpa penjagaan ini, urutan topologis tidak pernah
// selesai dan tidak ada satu pun task yang pernah dianggap siap dikerjakan.
await check('siklus dua arah diputus', () => {
  const r = normalizeGraph([T('T-01', ['T-02']), T('T-02', ['T-01'])]);
  return r.tasks.length === 2 && r.warnings.some((w) => w.includes('Siklus')) ? true : JSON.stringify(r);
});

await check('siklus tiga arah diputus dan semua task tetap ada', () => {
  const r = normalizeGraph([T('T-01', ['T-03']), T('T-02', ['T-01']), T('T-03', ['T-02'])]);
  return r.tasks.length === 3 ? true : `dapat ${r.tasks.length}`;
});

await check('tidak ada dependensi yang menunjuk ke belakang setelah diurutkan', () => {
  const r = normalizeGraph([T('T-01', ['T-03']), T('T-02'), T('T-03', ['T-02'])]);
  const pos = new Map(r.tasks.map((t, i) => [t.code, i]));
  const salah = r.tasks.flatMap((t) => t.deps.filter((d) => pos.get(d) > pos.get(t.code)));
  return salah.length === 0 ? true : `masih maju: ${salah.join(',')}`;
});

await check('task masukan tidak ikut termutasi', () => {
  const asli = T('T-01', ['T-99']);
  normalizeGraph([asli]);
  return eq(asli.deps, ['T-99']);
});

// readyTasks inilah yang dipakai `rancang next` untuk memilih task berikutnya.
await check('hanya task yang dependensinya selesai yang dianggap siap', () => {
  const siap = readyTasks([
    T('T-01', [], { status: 'done' }),
    T('T-02', ['T-01'], { status: 'todo' }),
    T('T-03', ['T-02'], { status: 'todo' })
  ]);
  return eq(siap.map((t) => t.code), ['T-02']);
});

await check('task yang sudah dikerjakan tidak ditawarkan lagi', () =>
  eq(readyTasks([T('T-01', [], { status: 'doing' })]).length, 0));

/* ------------------------------------------------------ llm/chain.js */

// Aturan ini menentukan model mana yang membakar kredit. Satu kesalahan urutan
// berarti setiap panggilan memakai model yang tidak dipilih siapa pun.

head('penyusunan rantai model');

const TIERS = ['reasoning', 'draft', 'fast'];
const ENV = ['kr/sonnet', 'kr/haiku', 'gemini/flash'];

await check('tanpa pilihan, rantai .env keluar apa adanya', () => eq(resolveChain({ chain: ENV }), ENV));

/* ------------------------------------------------------------- mode strict */

// Aturan yang paling menentukan di berkas ini. Model yang dipilih admin harus jadi
// SATU-SATUNYA yang dicoba: pengalihan diam-diam membuat tagihan dan kualitas
// keluaran tidak bisa diramalkan, dan itulah yang dulu terjadi.

await check('strict: pilihan global membuang seluruh cadangan', () =>
  eq(resolveChain({ chain: ENV, globalPref: 'ds/deepseek-v4-flash', strict: true }), ['ds/deepseek-v4-flash']));

await check('strict: timpaan plan juga tunggal', () =>
  eq(resolveChain({ chain: ENV, planPref: 'a/plan', globalPref: 'b/global', strict: true }), ['a/plan']));

// Tier yang dibiarkan "Ikut .env" tidak punya niat yang bisa dilanggar, jadi
// rantainya tetap utuh — jaring pengaman terakhir kalau admin belum memilih.
await check('strict tidak menyentuh tier tanpa pilihan', () =>
  eq(resolveChain({ chain: ENV, strict: true }), ENV));

await check('strict mati mengembalikan perilaku lama', () =>
  eq(resolveChain({ chain: ENV, globalPref: 'ds/deepseek-v4-flash', strict: false }), ['ds/deepseek-v4-flash', ...ENV]));

await check('pilihan baru naik ke depan tanpa membuang cadangan', () =>
  eq(resolveChain({ chain: ENV, globalPref: 'ds/deepseek' }), ['ds/deepseek', ...ENV]));

await check('pilihan yang sudah ada di rantai tidak terduplikasi', () =>
  eq(resolveChain({ chain: ENV, globalPref: 'kr/haiku' }), ['kr/haiku', 'kr/sonnet', 'gemini/flash']));

await check('timpaan plan mengalahkan setelan global', () =>
  eq(resolveChain({ chain: ENV, planPref: 'a/plan', globalPref: 'b/global' })[0], 'a/plan'));

await check('setelan global dipakai saat plan tidak menimpa', () =>
  eq(resolveChain({ chain: ENV, planPref: null, globalPref: 'b/global' })[0], 'b/global'));

// Plan yang menghapus timpaannya harus turun ke setelan global, bukan ke .env.
await check('timpaan plan kosong turun ke global, bukan langsung .env', () =>
  eq(resolveChain({ chain: ENV, planPref: '', globalPref: 'b/global' }), ['b/global', ...ENV]));

await check('rantai asli tidak ikut termutasi', () => {
  const asli = [...ENV];
  resolveChain({ chain: asli, globalPref: 'x/y' });
  return eq(asli, ENV);
});

await check('rantai kosong tetap menghasilkan pilihan tunggal', () =>
  eq(resolveChain({ chain: [], globalPref: 'x/y' }), ['x/y']));

head('pembersihan preferensi model');

await check('tier yang tidak disebut jadi null', () =>
  eq(normalizePrefs({ draft: 'kr/haiku' }, TIERS), { reasoning: null, draft: 'kr/haiku', fast: null }));

await check('spasi di tepi dipangkas', () => eq(normalizePrefs({ fast: '  kr/haiku  ' }, TIERS).fast, 'kr/haiku'));

// Nilai sampah tidak boleh sampai ke rantai model: ia akan berubah jadi permintaan HTTP.
await check('nilai bukan string ditolak', () =>
  eq(normalizePrefs({ draft: 42, fast: {}, reasoning: [] }, TIERS), {
    reasoning: null,
    draft: null,
    fast: null
  }));

await check('id model bespasi ditolak', () => eq(normalizePrefs({ draft: 'kr/a b' }, TIERS).draft, null));

await check('id model kepanjangan ditolak', () =>
  eq(normalizePrefs({ draft: 'k'.repeat(121) }, TIERS).draft, null));

await check('masukan bukan objek tidak melempar', () =>
  eq(normalizePrefs(null, TIERS), { reasoning: null, draft: null, fast: null }));

await check('array tidak diperlakukan sebagai objek preferensi', () =>
  eq(normalizePrefs(['kr/haiku'], TIERS), { reasoning: null, draft: null, fast: null }));

/* -------------------------------------------------------- lib/net.js */

// Pemilihan IP menentukan kunci pembatas laju. Salah potong = pembatas
// brute-force kata sandi bisa dilewati sepenuhnya hanya dengan satu header.
// nginx memakai $proxy_add_x_forwarded_for, yang MENAMBAHKAN alamat asli di
// BELAKANG apa pun yang dikirim klien.

head('alamat klien di belakang proxy');

const PALSU = '1.2.3.4';
const ASLI = '203.0.113.9';
const SOKET = '172.18.0.1';

await check('tanpa proxy tepercaya, header diabaikan sepenuhnya', () =>
  eq(pickClientIp({ forwardedFor: PALSU, socketAddress: SOKET, trustProxy: 0 }), SOKET));

await check('satu proxy: yang dipakai potongan TERAKHIR, bukan pertama', () =>
  eq(pickClientIp({ forwardedFor: PALSU + ', ' + ASLI, socketAddress: SOKET, trustProxy: 1 }), ASLI));

await check('satu proxy tanpa header palsu tetap benar', () =>
  eq(pickClientIp({ forwardedFor: ASLI, socketAddress: SOKET, trustProxy: 1 }), ASLI));

// Dua lapis, misalnya CDN di depan nginx: klien asli mundur satu posisi lagi.
await check('dua proxy tepercaya mundur dua posisi', () =>
  eq(pickClientIp({ forwardedFor: ASLI + ', 198.51.100.7', socketAddress: SOKET, trustProxy: 2 }), ASLI));

await check('rantai lebih pendek dari lapisan tidak keluar batas', () =>
  eq(pickClientIp({ forwardedFor: ASLI, socketAddress: SOKET, trustProxy: 3 }), ASLI));

await check('header kosong jatuh ke alamat soket', () =>
  eq(pickClientIp({ forwardedFor: '', socketAddress: SOKET, trustProxy: 1 }), SOKET));

await check('header berisi koma kosong tidak menghasilkan kunci kosong', () =>
  eq(pickClientIp({ forwardedFor: ' , , ', socketAddress: SOKET, trustProxy: 1 }), SOKET));

await check('tanpa soket maupun header menghasilkan penanda jelas', () =>
  eq(pickClientIp({}), 'unknown'));

await check('trustProxy bukan angka diperlakukan sebagai tanpa proxy', () =>
  eq(pickClientIp({ forwardedFor: PALSU, socketAddress: SOKET, trustProxy: 'ya' }), SOKET));

head('deteksi HTTPS di belakang proxy');

await check('sambungan TLS langsung selalu dianggap aman', () =>
  eq(pickSecure({ encrypted: true }), true));

await check('tanpa proxy tepercaya, X-Forwarded-Proto diabaikan', () =>
  eq(pickSecure({ forwardedProto: 'https', trustProxy: 0 }), false));

await check('dengan proxy tepercaya, X-Forwarded-Proto dihormati', () =>
  eq(pickSecure({ forwardedProto: 'https', trustProxy: 1 }), true));

await check('http di belakang proxy tetap tidak aman', () =>
  eq(pickSecure({ forwardedProto: 'http', trustProxy: 1 }), false));

await check('rantai proto memakai potongan pertama', () =>
  eq(pickSecure({ forwardedProto: 'https, http', trustProxy: 1 }), true));

/* ------------------------------------------- components/model-health.js */

// Label ini yang dibaca orang sebelum memilih model. Versi pertamanya menulis
// "terpakai 1x tanpa masalah" untuk model yang rekam jejaknya 1 berhasil : 2
// gagal — dan label itu ikut membuat model yang hampir selalu dialihkan terlihat
// sehat. Uji di bawah menjaga label tidak pernah lagi mengklaim lebih dari data.

head('label kesehatan model');

const tone = (e) => modelState(e).tone;
const label = (e) => modelState(e).label;

await check('tidak ada datanya sama sekali', () => eq(tone(undefined), 'todo'));

await check('hilang dari katalog ditandai merah', () =>
  eq(modelState({ inCatalog: false, oks: 9, fails: 0 }), { tone: 'missing', label: 'tidak ada di katalog' }));

await check('sedang didinginkan mengalahkan rekam jejak bagus', () =>
  eq(tone({ inCatalog: true, cooling: true, coolingSeconds: 42, oks: 99, fails: 0 }), 'cooling'));

await check('terdaftar tapi belum pernah dipakai tidak disebut siap', () => {
  const s = modelState({ inCatalog: true, oks: 0, fails: 0 });
  return s.tone === 'todo' && !/siap/i.test(s.label) ? true : JSON.stringify(s);
});

await check('selalu gagal ditandai merah', () =>
  eq(modelState({ inCatalog: true, oks: 0, fails: 8 }), { tone: 'missing', label: '8x dicoba, semuanya gagal' }));

await check('mulus sepenuhnya ditandai hijau', () =>
  eq(modelState({ inCatalog: true, oks: 39, fails: 0 }), {
    tone: 'ready',
    label: 'berhasil 39x, belum pernah gagal'
  }));

// Inilah kasus yang dulu salah: 1 berhasil : 2 gagal pernah berbunyi
// "terpakai 1x tanpa masalah" dengan titik hijau.
await check('sering gagal TIDAK pernah disebut tanpa masalah', () => {
  const s = modelState({ inCatalog: true, oks: 1, fails: 2 });
  if (s.tone === 'ready') return `masih hijau: ${JSON.stringify(s)}`;
  if (/tanpa masalah/i.test(s.label)) return `masih mengklaim tanpa masalah: ${s.label}`;
  return s.label.includes('67%') ? true : `persentase tidak disebut: ${s.label}`;
});

await check('kegagalan sesekali tetap hijau tapi tetap disebut', () => {
  const s = modelState({ inCatalog: true, oks: 50, fails: 2 });
  return s.tone === 'ready' && s.label.includes('gagal 2x') ? true : JSON.stringify(s);
});

await check('tepat di ambang sudah dianggap sering dialihkan', () =>
  eq(tone({ inCatalog: true, oks: 8, fails: 2 }), 'cooling'));

await check('tepat di bawah ambang masih hijau', () =>
  eq(tone({ inCatalog: true, oks: 9, fails: 1 }), 'ready'));

await check('label tidak pernah kosong', () =>
  [{}, { inCatalog: true }, { oks: 3, fails: 3 }, { cooling: true, coolingSeconds: 5 }].every(
    (e) => typeof label(e) === 'string' && label(e).length > 3
  ) || 'ada label kosong');

/* ------------------------------------------------------- lib/diff.js */

// Diff inilah yang dipakai orang untuk memutuskan apakah sebuah revisi model
// layak dipulihkan atau tidak. Kalau ia salah menandai baris, keputusannya ikut
// salah — dan dokumen yang benar bisa tertimpa yang buruk.

head('pembanding versi dokumen');

const L = (...baris) => baris.join('\n');
const jenis = (d) => d.rows.map((r) => r.type).join(',');
const teks = (d, t) => d.rows.filter((r) => r.type === t).map((r) => r.text).join('|');

await check('teks identik tidak menghasilkan perubahan', () => {
  const d = diffLines(L('a', 'b', 'c'), L('a', 'b', 'c'));
  return d.added === 0 && d.removed === 0 && jenis(d) === 'same,same,same' ? true : jenis(d);
});

await check('satu baris disisipkan di tengah', () => {
  const d = diffLines(L('a', 'c'), L('a', 'b', 'c'));
  return d.added === 1 && d.removed === 0 && teks(d, 'add') === 'b' ? true : JSON.stringify(d.rows);
});

await check('satu baris dihapus', () => {
  const d = diffLines(L('a', 'b', 'c'), L('a', 'c'));
  return d.added === 0 && d.removed === 1 && teks(d, 'del') === 'b' ? true : JSON.stringify(d.rows);
});

await check('baris diubah tercatat sebagai hapus lalu tambah', () => {
  const d = diffLines(L('a', 'lama', 'c'), L('a', 'baru', 'c'));
  return d.added === 1 && d.removed === 1 && teks(d, 'del') === 'lama' && teks(d, 'add') === 'baru'
    ? true
    : JSON.stringify(d.rows);
});

await check('dokumen kosong jadi berisi', () => {
  const d = diffLines('', L('a', 'b'));
  return d.removed === 0 && d.added >= 2 ? true : JSON.stringify(d.rows);
});

await check('nomor baris menunjuk posisi yang benar', () => {
  const d = diffLines(L('a', 'b', 'c'), L('a', 'X', 'c'));
  const del = d.rows.find((r) => r.type === 'del');
  const add = d.rows.find((r) => r.type === 'add');
  return del.aNo === 2 && add.bNo === 2 ? true : `del.aNo=${del.aNo} add.bNo=${add.bNo}`;
});

// Ini bentuk perubahan yang paling sering terjadi: satu bagian PRD ditulis ulang
// sementara sisanya utuh. Kalau awalan/akhiran tidak dipotong, seluruh dokumen
// tampak berubah dan diff-nya tidak berguna.
await check('perubahan kecil di dokumen besar tetap kecil', () => {
  const dasar = Array.from({ length: 400 }, (_, i) => 'baris ' + i);
  const ubah = [...dasar];
  ubah[200] = 'baris 200 (direvisi)';
  const d = diffLines(dasar.join('\n'), ubah.join('\n'));
  return d.added === 1 && d.removed === 1 ? true : `added=${d.added} removed=${d.removed}`;
});

await check('penambahan di akhir tidak menggeser baris sebelumnya', () => {
  const d = diffLines(L('a', 'b'), L('a', 'b', 'c'));
  return jenis(d) === 'same,same,add' ? true : jenis(d);
});

await check('dokumen besar tetap dibandingkan tepat', () => {
  const a = Array.from({ length: 900 }, (_, i) => 'x' + i).join('\n');
  const b = Array.from({ length: 900 }, (_, i) => (i === 10 ? 'diubah' : 'x' + i)).join('\n');
  const d = diffLines(a, b);
  return d.exact === true && d.added === 1 ? true : `exact=${d.exact} added=${d.added}`;
});

// Di atas ambang, hasilnya harus tetap benar meski tidak dipetakan baris per baris.
await check('daerah sangat besar jatuh ke diff kasar, bukan menggantung', () => {
  const a = Array.from({ length: 1400 }, (_, i) => 'a' + i).join('\n');
  const b = Array.from({ length: 1400 }, (_, i) => 'b' + i).join('\n');
  const d = diffLines(a, b);
  return d.exact === false && d.removed === 1400 && d.added === 1400 ? true : `exact=${d.exact} ${d.removed}/${d.added}`;
});

head('peringkasan diff');

await check('blok sama yang panjang diciutkan', () => {
  const dasar = Array.from({ length: 100 }, (_, i) => 'b' + i);
  const ubah = [...dasar];
  ubah[50] = 'diubah';
  const r = ringkas(diffLines(dasar.join('\n'), ubah.join('\n')).rows);
  const adaSkip = r.some((x) => x.type === 'skip');
  return adaSkip && r.length < 25 ? true : `panjang=${r.length} skip=${adaSkip}`;
});

await check('blok sama yang pendek dibiarkan utuh', () => {
  const r = ringkas(diffLines(L('a', 'b', 'X'), L('a', 'b', 'Y')).rows);
  return r.every((x) => x.type !== 'skip') ? true : JSON.stringify(r);
});

await check('semua baris berubah tidak menghasilkan penciutan', () => {
  const r = ringkas(diffLines(L('a', 'b'), L('c', 'd')).rows);
  return r.every((x) => x.type !== 'skip') ? true : JSON.stringify(r);
});

/* ----------------------------------------------------- pipeline/ears.js */

// Pemeriksa ini yang menentukan butir mana yang dianggap belum bisa diverifikasi,
// dan daftarnya dikirim mentah-mentah ke tahap Audit. Salah menandai berarti
// auditor melaporkan temuan palsu, atau melewatkan yang sungguhan.

head('bentuk requirement EARS');

await check('bentuk selalu berlaku dikenali', () =>
  eq(bentukEars('SISTEM HARUS mencatat setiap perubahan stok.'), 'selalu'));

await check('bentuk dipicu kejadian dikenali', () =>
  eq(bentukEars('KETIKA kasir menekan Simpan, SISTEM HARUS mengurangi stok.'), 'kejadian'));

await check('bentuk berlaku selama keadaan dikenali', () =>
  eq(bentukEars('SELAMA koneksi terputus, SISTEM HARUS menonaktifkan tombol Simpan.'), 'keadaan'));

await check('bentuk penanganan kondisi dikenali', () =>
  eq(bentukEars('JIKA stok tidak cukup, MAKA SISTEM HARUS menolak pesanan.'), 'kondisi'));

// Inilah bentuk yang mau dihilangkan: tidak menyebut pemicu, tidak bisa diuji.
await check('prosa bebas ditolak', () =>
  eq(bentukEars('Pengguna bisa menambah produk dengan nama dan harga.'), null));

await check('kata kunci huruf kecil ditolak', () =>
  eq(bentukEars('ketika kasir menekan Simpan, sistem harus mengurangi stok.'), null));

await check('KETIKA tanpa SISTEM HARUS ditolak', () =>
  eq(bentukEars('KETIKA kasir menekan Simpan, stok berkurang.'), null));

await check('JIKA tanpa MAKA ditolak', () =>
  eq(bentukEars('JIKA stok tidak cukup, SISTEM HARUS menolak pesanan.'), null));

await check('SISTEM HARUS tanpa perilaku ditolak', () => eq(bentukEars('SISTEM HARUS'), null));

await check('spasi di tepi tidak mengganggu', () =>
  eq(bentukEars('   SISTEM HARUS mencatat waktu.   '), 'selalu'));

head('pembacaan butir kemampuan dari PRD');

const PRD_EARS = [
  '## Fitur',
  '',
  '### Catat pesanan',
  '- **Prioritas:** MUST',
  '- **Kemampuan konkret:**',
  '  - KETIKA kasir menekan Simpan pesanan, SISTEM HARUS mengurangi stok bahan.',
  '  - Pesanan bisa diubah sebelum disimpan.',
  '- **Di luar cakupan fitur ini:**',
  '  - Pembayaran non-tunai.',
  '',
  '### Kelola menu',
  '- **Prioritas:** SHOULD',
  '- **Kemampuan konkret:**',
  '  - SISTEM HARUS menyimpan harga menu dalam rupiah bulat.'
].join('\n');

await check('butir terbaca dari tiap fitur', () => {
  const b = butirKemampuan(PRD_EARS);
  return b.length === 3 ? true : JSON.stringify(b);
});

// Butir di bawah "Di luar cakupan" bukan requirement; ikut terbaca berarti
// auditor akan melaporkan temuan palsu.
await check('butir di luar blok kemampuan tidak ikut terbaca', () => {
  const b = butirKemampuan(PRD_EARS);
  return b.every((x) => !/Pembayaran non-tunai/.test(x.teks)) ? true : JSON.stringify(b);
});

await check('nama fitur ikut tercatat di tiap butir', () => {
  const b = butirKemampuan(PRD_EARS);
  return b[0].fitur === 'Catat pesanan' && b[2].fitur === 'Kelola menu' ? true : JSON.stringify(b.map((x) => x.fitur));
});

await check('penanda tebal tanpa titik dua tetap dikenali', () => {
  const md = ['### A', '- Kemampuan konkret', '  - SISTEM HARUS jalan.'].join('\n');
  return eq(butirKemampuan(md).length, 1);
});

head('laporan pelanggaran untuk tahap Audit');

await check('menghitung sesuai dan melanggar', () => {
  const r = periksaEars(PRD_EARS);
  return r.total === 3 && r.sesuai === 2 && r.pelanggaran.length === 1 ? true : JSON.stringify(r);
});

await check('pelanggaran menyebut fitur asalnya', () =>
  eq(periksaEars(PRD_EARS).pelanggaran[0].fitur, 'Catat pesanan'));

await check('laporan menyebut butir yang melanggar', () => {
  const l = laporanEars(PRD_EARS);
  return /Pesanan bisa diubah/.test(l) && /1 butir|2 dari 3/.test(l) ? true : l.slice(0, 160);
});

// Dokumen tanpa bagian Fitur tidak boleh menghasilkan laporan — tahap lain juga
// memanggil buildCtx, dan laporan kosong yang tertempel cuma jadi derau di prompt.
await check('dokumen tanpa butir menghasilkan laporan kosong', () => eq(laporanEars('# Kosong'), ''));

await check('semua butir sesuai menghasilkan laporan positif', () => {
  const bersih = ['### A', '- **Kemampuan konkret:**', '  - SISTEM HARUS jalan.'].join('\n');
  const l = laporanEars(bersih);
  return /semuanya sudah berbentuk EARS/.test(l) ? true : l;
});

await check('masukan kosong tidak melempar', () => eq(periksaEars(undefined).total, 0));

/* ----------------------------------------------------- pipeline/repo.js */

// Ringkasan ini ikut di SETIAP tahap. Kalau ia salah menyebut stack yang
// terpasang, seluruh sebelas dokumen ikut salah — dan salahnya terlihat
// meyakinkan, karena angkanya datang dari repo sungguhan.

head('pembersihan hasil pindaian repo');

const PKG = JSON.stringify({
  dependencies: { express: '^4', pg: '^8', 'tak-dikenal-xyz': '^1' },
  devDependencies: { vitest: '^1', typescript: '^5' },
  scripts: { test: 'vitest run', dev: 'node src/index.js' }
});

const SCAN = {
  root: 'toko',
  files: [
    { path: 'src/index.js', bytes: 100 },
    { path: 'src/db.js', bytes: 50 },
    { path: 'web/app.jsx', bytes: 70 }
  ],
  manifests: { 'package.json': PKG, 'rahasia.env': 'JANGAN IKUT' },
  readme: '# Toko',
  git: { branch: 'main', commit: 'abc123', remote: 'git@contoh:toko.git' }
};

await check('pindaian normal terbaca utuh', () => eq(normalizeScan(SCAN).files.length, 3));

// Manifest di luar daftar putih adalah jalur bocornya berkas rahasia ke prompt.
await check('manifest di luar daftar izin dibuang', () =>
  eq(Object.keys(normalizeScan(SCAN).manifests), ['package.json']));

await check('path windows dinormalkan jadi garis miring', () => {
  const n = normalizeScan({ files: [{ path: 'src\\lib\\a.js', bytes: 1 }] });
  return eq(n.files[0].path, 'src/lib/a.js');
});

await check('path keluar folder ditolak', () => {
  const n = normalizeScan({ files: [{ path: '../../etc/passwd', bytes: 1 }, { path: 'ok.js', bytes: 1 }] });
  return eq(n.files.map((f) => f.path), ['ok.js']);
});

await check('masukan sampah tidak melempar', () =>
  eq(normalizeScan(null).files.length, 0) === true && eq(normalizeScan('bukan objek').files.length, 0));

head('pembacaan dependency dan perintah');

await check('dependency dikenal diberi label', () => {
  const d = dependencies(normalizeScan(SCAN).manifests);
  return ['Express', 'PostgreSQL', 'Vitest', 'TypeScript'].every((x) => d.dikenal.includes(x))
    ? true
    : JSON.stringify(d.dikenal);
});

// Membuang yang tidak dikenal berarti menebak "tidak penting" — lebih berbahaya
// daripada sedikit derau di prompt.
await check('dependency tak dikenal tetap dibawa', () =>
  eq(dependencies(normalizeScan(SCAN).manifests).lain.includes('tak-dikenal-xyz'), true));

await check('manifest rusak tidak menggagalkan pembacaan', () =>
  eq(dependencies({ 'package.json': '{bukan json' }).dikenal.length, 0));

await check('requirements.txt terbaca', () => {
  const d = dependencies({ 'requirements.txt': '# komentar\nDjango==4.2\npytest>=7\n' });
  return d.dikenal.includes('Django') && d.dikenal.includes('pytest') ? true : JSON.stringify(d.dikenal);
});

await check('scripts terbaca dari package.json', () =>
  eq(Object.keys(scripts(normalizeScan(SCAN).manifests)), ['test', 'dev']));

head('ringkasan susunan repo');

await check('sebaran bahasa dihitung dari ekstensi', () => {
  const b = bahasa(SCAN.files);
  return b[0][0] === 'js' && b[0][1] === 2 ? true : JSON.stringify(b);
});

await check('folder tingkat atas diringkas beserta jumlahnya', () => {
  const l = layout(SCAN.files);
  return l.find(([d]) => d === 'src/')?.[1] === 2 ? true : JSON.stringify(l);
});

await check('berkas di akar diberi label sendiri', () =>
  eq(layout([{ path: 'index.js', bytes: 1 }])[0][0], '(akar)'));

head('blok prompt kode yang sudah ada');

await check('pindaian kosong menghasilkan blok kosong', () => eq(repoBlock(null), '') === true && eq(repoBlock({ files: [] }), ''));

// Tanpa aturannya, model membaca daftar berkas lalu tetap menulis rencana
// seolah proyeknya baru.
await check('blok memuat aturan, bukan cuma fakta', () => {
  const b = repoBlock(normalizeScan(SCAN));
  return /JANGAN merancang ulang/.test(b) && /Dilarang mengarang path/.test(b) ? true : b.slice(0, 120);
});

await check('blok menyebut stack yang terpasang', () =>
  eq(/Express/.test(repoBlock(normalizeScan(SCAN))), true));

await check('blok menyebut perintah yang tersedia', () =>
  eq(/vitest run/.test(repoBlock(normalizeScan(SCAN))), true));

await check('repo kecil ditulis berkas per berkas', () =>
  eq(/src\/index\.js/.test(repoBlock(normalizeScan(SCAN))), true));

// Repo besar tidak boleh menghabiskan jendela konteks tiap tahap.
await check('repo besar diringkas jadi susunan folder', () => {
  const banyak = { files: Array.from({ length: 900 }, (_, i) => ({ path: `src/m${i}/a.js`, bytes: 1 })) };
  const b = repoBlock(normalizeScan(banyak));
  return /Susunan folder/.test(b) && b.length < 6100 ? true : `panjang=${b.length}`;
});

await check('blok tidak pernah melewati anggaran', () => {
  const raksasa = {
    files: Array.from({ length: 130 }, (_, i) => ({ path: 'a'.repeat(90) + i + '.js', bytes: 1 })),
    readme: 'x'.repeat(3000)
  };
  return eq(repoBlock(normalizeScan(raksasa)).length <= 6100, true);
});

// README adalah satu-satunya keterangan tentang APA proyek ini dan kenapa ia
// dibangun begitu. Kalau ia yang dikorbankan saat anggaran habis, blok ini jadi
// daftar berkas tanpa makna — dan itu yang terjadi sebelum urutannya dibalik.
await check('README diprioritaskan di atas daftar berkas', () => {
  const banyak = {
    files: Array.from({ length: 120 }, (_, i) => ({ path: `src/modul-${i}/berkas-panjang-sekali.js`, bytes: 1 })),
    readme: 'PENANDA README ' + 'x'.repeat(1500)
  };
  const b = repoBlock(normalizeScan(banyak));
  const iR = b.indexOf('PENANDA README');
  const iD = b.indexOf('Seluruh berkas');
  return iR > -1 && iD > -1 && iR < iD ? true : `readme@${iR} daftar@${iD}`;
});

await check('daftar dipotong di batas baris, bukan di tengah path', () => {
  const banyak = {
    files: Array.from({ length: 130 }, (_, i) => ({ path: `src/modul-${i}/berkas-yang-namanya-panjang.js`, bytes: 1 })),
    readme: 'y'.repeat(2000)
  };
  const b = repoBlock(normalizeScan(banyak));
  if (!/daftar berkas dipotong/.test(b)) return 'daftar tidak dipotong sama sekali';
  const sebelum = b.split('… (daftar berkas dipotong)')[0];
  const akhir = sebelum.trimEnd().split('\n').pop().trim();
  return akhir.endsWith('.js') ? true : `baris terakhir separuh: ${akhir}`;
});

head('ringkasan untuk antarmuka');

await check('ringkasan null untuk plan tanpa repo', () => eq(repoSummary(null), null));

await check('ringkasan memuat yang dibutuhkan layar', () => {
  const r = repoSummary(normalizeScan(SCAN));
  return r.files === 3 && r.branch === 'main' && r.detected.includes('Express') && r.scripts.includes('test')
    ? true
    : JSON.stringify(r);
});

/* --------------------------------------------------- pipeline/change.js */

// Analisis ini menentukan tahap mana yang ditandai basi setelah sebuah perubahan
// diajukan. Menandai terlalu sedikit meninggalkan dokumen yang saling
// bertentangan tanpa ada yang tahu; melepas terlalu banyak melakukan hal yang
// sama, diam-diam.

head('analisis dampak perubahan');

await check('titik masuk ikut terhitung basi', () => eq(impactOf(['tasks']), ['tasks', 'agentkit']));

await check('rantai penuh dari tahap paling awal', () => eq(impactOf(['interrogate']).length, URUTAN.length));

await check('tahap terakhir tidak menyeret apa pun', () => eq(impactOf(['agentkit']), ['agentkit']));

// PRD ditulis empat tahap ke bagian yang berbeda. Bagian yang ditulis LEBIH DULU
// tidak mungkin terpengaruh oleh yang ditulis sesudahnya.
await check('mengubah Skema tidak menyeret Alur yang ditulis lebih dulu', () => {
  const kena = impactOf(['schema']);
  return !kena.includes('flows') && kena.includes('contract') ? true : kena.join(',');
});

await check('mengubah Alur menyeret Skema yang membacanya', () =>
  eq(impactOf(['flows']).includes('schema'), true));

await check('id tahap yang tidak dikenal diabaikan', () => eq(impactOf(['ngawur', 'palsu']), []));

await check('masukan kosong menghasilkan dampak kosong', () =>
  eq(impactOf([]), []) === true && eq(impactOf(null), []));

await check('dua titik masuk digabung, bukan dijumlah ganda', () => {
  const a = impactOf(['features', 'tasks']);
  return eq(a, impactOf(['features']));
});

await check('hasil selalu berurutan sesuai pipeline', () => {
  const kena = impactOf(['stack']);
  const urut = [...kena].sort((x, y) => URUTAN.indexOf(x) - URUTAN.indexOf(y));
  return eq(kena, urut);
});

head('pembersihan titik masuk');

await check('duplikat dibuang', () => eq(normalizeEntry(['tasks', 'tasks']), ['tasks']));
await check('string tunggal diterima', () => eq(normalizeEntry('brief'), ['brief']));
await check('bukan array dan bukan string jadi kosong', () => eq(normalizeEntry(42), []));

head('dampak dari dokumen yang disunting langsung');

// Tiga jalur menulis PRD di luar pipeline: tambalan chat, simpan manual di tab
// Dokumen, dan pemulihan versi. Sebelumnya tidak satu pun menandai apa-apa, jadi
// Audit dan Task tetap terkunci sambil mengaku sejalan dengan PRD yang berubah.

await check('berkas PRD tanpa sebutan bagian berarti seluruh bagian', () =>
  eq(dokumenDari('docs/02-prd.md'), ['prd:features', 'prd:flows', 'prd:schema', 'prd:contract']));

await check('bagian PRD yang disebut saja yang dianggap berubah', () =>
  eq(dokumenDari('docs/02-prd.md', ['contract']), ['prd:contract']));

await check('berkas turunan yang disusun kode tidak membasikan apa pun', () =>
  eq(
    [
      ...dokumenDari('docs/07-lock.md'),
      ...dokumenDari('docs/00-status.md'),
      ...dokumenDari('docs/tasks.json'),
      ...dokumenDari('docs/08-rincian.md')
    ],
    []
  ));

await check('menyunting Kontrak membasikan Audit, Task, dan Aturan Agent', () =>
  eq(impactOfDocs(['prd:contract']), ['design', 'audit', 'tasks', 'agentkit']));

await check('tahap yang menulis dokumennya sendiri tidak ikut basi', () =>
  impactOfDocs(['prd:contract']).includes('contract') ? 'contract ikut ditandai basi' : true);

await check('menyunting brief merambat sampai ke ujung', () => {
  const basi = impactOfDocs(['brief']);
  return basi.includes('stack') && basi.includes('tasks') && basi.includes('agentkit')
    ? true
    : `dapat ${basi.join(', ')}`;
});

await check('menyunting daftar task hanya membasikan Aturan Agent', () =>
  eq(impactOfDocs(['tasks']), ['agentkit']));

await check('dokumen kosong tidak membasikan apa pun', () => eq(impactOfDocs([]), []));

await check('hasilnya selalu berurutan sesuai urutan tahap', () => {
  const basi = impactOfDocs(['prd:features']);
  const urut = [...basi].sort((a, b) => URUTAN.indexOf(a) - URUTAN.indexOf(b));
  return eq(basi, urut);
});

head('ringkasan dampak untuk pengguna');

await check('memisahkan yang diminta dari yang ikut terbawa', () => {
  const r = impactSummary(['design']);
  return r.entry.length === 1 && r.cascade.length === 3 && !r.cascade.includes('design')
    ? true
    : JSON.stringify(r);
});

await check('memakai judul tahap kalau diberikan', () =>
  eq(/Aturan Agent/.test(impactSummary(['agentkit'], { agentkit: 'Aturan Agent' }).text), true));

head('pelepasan basi setelah hasil ternyata sama');

const BASI = impactOf(['features']);

// Inilah penjagaan yang paling penting di berkas ini: dipanggil sebelum ada
// tahap yang terbukti stabil, ia pernah melepas seluruh rantai sekaligus.
await check('tanpa tahap yang terbukti stabil, tidak ada yang dilepas', () =>
  eq(releasable(BASI, [], ['features']), []));

await check('titik masuk tidak pernah dilepas otomatis', () => {
  const lepas = releasable(BASI, ['features'], ['features']);
  return !lepas.includes('features') ? true : lepas.join(',');
});

// Kalau masukan sebuah tahap tidak berubah sama sekali, keluarannya yang lama
// masih sah — dan itu berlaku sampai ujung rantai.
await check('hasil yang sama melepas seluruh rantai di bawahnya', () => {
  const lepas = releasable(BASI, ['features'], ['features']);
  return lepas.length === BASI.length - 1 ? true : `${lepas.length} dari ${BASI.length - 1}`;
});

await check('tahap yang belum ditandai basi tidak ikut dilepas', () => {
  const lepas = releasable(['tasks', 'agentkit'], ['tasks'], ['tasks']);
  return !lepas.includes('brief') && !lepas.includes('features') ? true : lepas.join(',');
});

await check('pelepasan berhenti di tahap yang masih membaca dokumen ragu', () => {
  // design masih basi dan belum terbukti stabil, jadi audit yang membacanya tetap basi.
  const lepas = releasable(['design', 'audit', 'tasks'], ['tasks'], ['design']);
  return !lepas.includes('audit') ? true : lepas.join(',');
});

head('status penyelesaian perubahan');

await check('belum selesai selama masih ada yang basi', () =>
  eq(isApplied(['features', 'flows'], ['flows']), false));

await check('selesai kalau tidak ada lagi yang basi', () => eq(isApplied(['features', 'flows'], []), true));

await check('daftar terdampak kosong dianggap selesai', () => eq(isApplied([], ['features']), true));

/* ------------------------------------------------ pipeline/breakdown.js */

// Dua berkas ini yang akhirnya membawa sub-fitur ke dalam .zip — sebelumnya
// terukur NOL kemunculan di dokumen mana pun. Kalau penyusunnya salah, yang
// hilang bukan sekadar tampilan, melainkan satu-satunya jembatan antara peta
// fitur di layar dan pekerjaan yang diserahkan ke coding agent.

head('dokumen rincian fitur');

const BD_F = [
  { id: 'f1', title: 'Catat pesanan', summary: 'Kasir mencatat pesanan.', priority: 'MUST' },
  { id: 'f2', title: 'Kelola stok', summary: '', priority: 'SHOULD' }
];
const BD_S = [
  { id: 's1', feature_id: 'f1', title: 'Pilih item dari menu', summary: 'Ringkas.' },
  { id: 's2', feature_id: 'f1', title: 'Hitung total otomatis', summary: '' }
];
const BD_T = [
  { code: 'T-01', title: 'Setup proyek', featureId: null, subfeatureId: null, deps: [], status: 'todo' },
  { code: 'T-02', title: 'Layar menu', featureId: 'f1', subfeatureId: 's1', deps: ['T-01'], status: 'done' },
  { code: 'T-03', title: 'Keranjang', featureId: 'f1', subfeatureId: 's2', deps: ['T-02'], status: 'todo' },
  { code: 'T-04', title: 'Validasi pesanan', featureId: 'f1', subfeatureId: null, deps: [], status: 'todo' },
  { code: 'T-05', title: 'Form stok', featureId: 'f2', subfeatureId: null, deps: [], status: 'todo' }
];

const BD_MD = buildBreakdown({ features: BD_F, subfeatures: BD_S, tasks: BD_T });

await check('fitur dan sub-fitur muncul sebagai heading', () =>
  /## Catat pesanan/.test(BD_MD) && /### Pilih item dari menu/.test(BD_MD) ? true : BD_MD.slice(0, 200));

await check('task tercantum di bawah sub-fiturnya', () => {
  const bagian = BD_MD.slice(BD_MD.indexOf('### Pilih item'), BD_MD.indexOf('### Hitung total'));
  return /T-02/.test(bagian) && !/T-03/.test(bagian) ? true : bagian;
});

// Menyembunyikan task yang belum dipetakan membuat dokumen terlihat rapi sambil
// menyesatkan: pekerjaannya tetap harus dikerjakan.
await check('task yang belum dipetakan tetap disebut, bukan disembunyikan', () =>
  /Belum dipetakan ke sub-fitur/.test(BD_MD) && /T-04/.test(BD_MD) ? true : 'T-04 hilang');

await check('task lintas fitur punya bagiannya sendiri', () =>
  /Pekerjaan lintas fitur/.test(BD_MD) && /T-01/.test(BD_MD) ? true : 'T-01 hilang');

await check('fitur tanpa sub-fitur ditandai apa adanya', () => {
  const bagian = BD_MD.slice(BD_MD.indexOf('## Kelola stok'));
  return /Belum dipecah jadi sub-fitur/.test(bagian) && /T-05/.test(bagian) ? true : bagian.slice(0, 160);
});

await check('memuat peringatan jangan disunting tangan', () => /JANGAN disunting tangan/.test(BD_MD));

await check('ringkasan menghitung yang sudah terpetakan', () =>
  /2 sudah terpetakan/.test(BD_MD) ? true : BD_MD.split('\n').find((b) => /terpetakan/.test(b)) || 'tidak ada');

await check('plan kosong tidak melempar', () => typeof buildBreakdown({}) === 'string');

head('indeks task untuk mesin');

const BD_IDX = JSON.parse(buildTaskIndex({ features: BD_F, subfeatures: BD_S, tasks: BD_T }));

await check('JSON-nya sah dan memuat seluruh task', () => eq(BD_IDX.tasks.length, 5));

// Inilah gunanya: agent bisa mengerjakan satu task tanpa membuka markdown.
await check('tiap task membawa isi, bukan cuma rujukan', () => {
  const t = BD_IDX.tasks.find((x) => x.code === 'T-02');
  return 'verify' in t && 'read' in t && 'acceptance' in t && 'deps' in t ? true : Object.keys(t).join(',');
});

await check('nama fitur dan sub-fitur ikut, bukan id mentah', () => {
  const t = BD_IDX.tasks.find((x) => x.code === 'T-02');
  return t.feature === 'Catat pesanan' && t.subfeature === 'Pilih item dari menu' ? true : JSON.stringify(t);
});

await check('task tanpa fitur bernilai null, bukan id menggantung', () => {
  const t = BD_IDX.tasks.find((x) => x.code === 'T-01');
  return t.feature === null && t.subfeature === null ? true : JSON.stringify(t);
});

await check('ringkasan menghitung yang selesai', () => eq(BD_IDX.ringkasan.selesai, 1));

head('urutan pengerjaan yang aman');

await check('dependensi selalu lebih dulu', () => {
  const u = urutanAman(BD_T);
  return u.indexOf('T-01') < u.indexOf('T-02') && u.indexOf('T-02') < u.indexOf('T-03')
    ? true
    : u.join(',');
});

await check('seluruh task masuk urutan', () => eq(urutanAman(BD_T).length, 5));

// Menolak menghasilkan urutan sama sekali membuat indeksnya tidak berguna justru
// pada plan yang paling perlu diperiksa.
await check('lingkaran dependensi tidak menggantung', () => {
  const siklus = [
    { code: 'A', deps: ['B'] },
    { code: 'B', deps: ['A'] },
    { code: 'C', deps: [] }
  ];
  const u = urutanAman(siklus);
  return u.length === 3 && u[0] === 'C' ? true : u.join(',');
});

await check('dependensi ke task yang tidak ada diabaikan', () => {
  const u = urutanAman([{ code: 'A', deps: ['HANTU'] }]);
  return eq(u, ['A']);
});

await check('daftar kosong menghasilkan urutan kosong', () => eq(urutanAman([]), []));

/* -------------------------------------------------- pipeline/suggest.js */

// Saran AI untuk satu node roadmap. Yang diuji di sini bukan mutu sarannya —
// itu urusan model — melainkan dua hal yang kalau salah membuat saran berbahaya:
// prompt yang membocorkan node lain, dan jawaban model yang diterima mentah.

head('prompt saran node');

const NODE_TASK = {
  title: 'Halaman /masuk',
  description: 'Form satu kolom.',
  verify: 'npm test',
  files: ['web/masuk.jsx'],
  deps: ['T-01'],
  acceptance: ['Tombol nonaktif selagi mengirim']
};

await check('jenis node yang tidak dikenal ditolak', () => {
  try {
    buildSuggestPrompt({ kind: 'epik', node: {} });
    return 'tidak melempar';
  } catch (err) {
    return /tidak dikenal/.test(err.message) ? true : err.message;
  }
});

await check('prompt menyebut jenis node yang sedang dirapikan', () => {
  const { system } = buildSuggestPrompt({ kind: 'subfeature', node: { title: 'A' } });
  return /sub-fitur/.test(system) ? true : system.slice(0, 120);
});

await check('mode menentukan arahan yang dikirim', () => {
  const a = buildSuggestPrompt({ kind: 'feature', mode: 'sederhanakan', node: {} }).system;
  const b = buildSuggestPrompt({ kind: 'feature', mode: 'perjelas', node: {} }).system;
  return /Pendekkan/.test(a) && /bisa diverifikasi/.test(b) && a !== b ? true : 'arahan tidak berbeda';
});

// Mode yang tidak dikenal jatuh ke bawaan, bukan melempar: nama mode datang dari
// klien, dan menolak seluruh permintaan karena satu string asing tidak menolong.
await check('mode asing jatuh ke bawaan, tidak melempar', () => {
  const { system } = buildSuggestPrompt({ kind: 'feature', mode: 'ngawur', node: {} });
  return /Pendekkan/.test(system) ? true : system.slice(0, 120);
});

await check('seluruh field node ikut dikirim, termasuk yang berupa daftar', () => {
  const teks = nodeSebagaiTeks('task', NODE_TASK);
  return /title: Halaman/.test(teks) && /- web\/masuk.jsx/.test(teks) && /verify: npm test/.test(teks)
    ? true
    : teks;
});

await check('field kosong disebut kosong, bukan dihilangkan', () =>
  /description: \(kosong\)/.test(nodeSebagaiTeks('task', { title: 'A' })) ? true : nodeSebagaiTeks('task', { title: 'A' }));

await check('judul tetangga ikut supaya saran tidak tumpang tindih', () => {
  const { user } = buildSuggestPrompt({ kind: 'subfeature', node: { title: 'A' }, saudara: ['Sudah ada di B'] });
  return /Sudah ada di B/.test(user) ? true : user.slice(0, 200);
});

// Node yang dikirim hanya SATU. Kalau seluruh isi plan ikut, model mulai
// menyarankan perubahan untuk node yang tidak sedang dilihat siapa pun.
await check('konteks panjang dipangkas, bukan dikirim utuh', () => {
  const { user } = buildSuggestPrompt({ kind: 'feature', node: {}, brief: 'x'.repeat(9000) });
  return user.length < 3000 ? true : `panjang ${user.length}`;
});

await check('instruksi bebas dari pengguna ikut terkirim', () => {
  const { user } = buildSuggestPrompt({ kind: 'task', mode: 'bebas', instruksi: 'Pakai bahasa Inggris', node: {} });
  return /Pakai bahasa Inggris/.test(user) ? true : user.slice(-200);
});

head('membersihkan jawaban model');

await check('markdown dari model dibuang', () => {
  const { saran } = normalizeSuggestion('feature', { title: '**Fitur A**', summary: 'Pakai `kode`' });
  return saran.title === 'Fitur A' && saran.summary === 'Pakai kode' ? true : JSON.stringify(saran);
});

await check('field di luar bentuk node diabaikan', () => {
  const { saran } = normalizeSuggestion('subfeature', { title: 'A', priority: 'MUST', status: 'done' });
  return eq(Object.keys(saran), ['title']);
});

await check('prioritas yang tidak dikenal ditolak dan dilaporkan', () => {
  const { saran, dibuang } = normalizeSuggestion('feature', { priority: 'PENTING BANGET' });
  return !('priority' in saran) && dibuang.length === 1 ? true : JSON.stringify({ saran, dibuang });
});

await check('prioritas yang sah diterima apa adanya', () =>
  normalizeSuggestion('feature', { priority: 'should' }).saran.priority === 'SHOULD' ? true : 'tidak diterima');

// Dependensi karangan adalah cara paling senyap sebuah saran merusak plan: ia
// tampak benar di formulir, dan baru terasa waktu urutan pengerjaan dihitung.
await check('kode dependensi yang tidak ada ditolak', () => {
  const { saran, dibuang } = normalizeSuggestion(
    'task',
    { deps: ['T-01', 'T-99'] },
    { kodeSah: new Set(['T-01', 'T-02']) }
  );
  return eq(saran.deps, ['T-01']) === true && /T-99/.test(dibuang.join(' ')) ? true : JSON.stringify({ saran, dibuang });
});

await check('task tidak boleh bergantung pada dirinya sendiri', () => {
  const { saran, dibuang } = normalizeSuggestion(
    'task',
    { deps: ['T-05'] },
    { kodeSah: new Set(['T-05']), kodeSendiri: 'T-05' }
  );
  return eq(saran.deps, []) === true && /sendiri/.test(dibuang.join(' ')) ? true : JSON.stringify({ saran, dibuang });
});

await check('dependensi ganda dijadikan satu', () => {
  const { saran } = normalizeSuggestion('task', { deps: ['T-01', 't-01'] }, { kodeSah: new Set(['T-01']) });
  return eq(saran.deps, ['T-01']);
});

await check('daftar yang dikirim sebagai teks berbaris tetap terbaca', () => {
  const { saran } = normalizeSuggestion('task', { acceptance: '- satu\n- dua' });
  return eq(saran.acceptance, ['satu', 'dua']);
});

await check('jawaban yang bukan objek tidak menjatuhkan apa pun', () => {
  const { saran, alasan } = normalizeSuggestion('task', ['bukan objek']);
  return eq(Object.keys(saran), []) === true && alasan === '' ? true : JSON.stringify({ saran, alasan });
});

await check('alasan model ikut terbawa', () =>
  normalizeSuggestion('feature', { alasan: 'Dipendekkan.' }).alasan === 'Dipendekkan.' ? true : 'hilang');

head('menyebut apa yang berubah');

// Model yang menjawab "sudah baik" dan mengembalikan isi yang sama harus terlihat
// sebagai "tidak ada usulan", bukan sebagai saran yang menunggu disetujui.
await check('isi yang sama persis berarti tidak ada perubahan', () =>
  eq(ringkasPerubahan('task', NODE_TASK, { ...NODE_TASK }), []));

await check('field yang berubah disebut satu per satu', () =>
  eq(ringkasPerubahan('feature', { title: 'A', summary: 'B' }, { title: 'C', summary: 'B' }), ['title']));

await check('perubahan isi daftar ikut terhitung', () =>
  eq(ringkasPerubahan('task', { files: ['a'] }, { files: ['a', 'b'] }), ['files']));

// Field yang tidak dikirim model bukan berarti dikosongkan — itu beda antara
// "tidak diubah" dan "dihapus", dan menyamakannya menghapus isi diam-diam.
await check('field yang tidak disarankan tidak dihitung berubah', () =>
  eq(ringkasPerubahan('feature', { title: 'A', summary: 'B' }, { title: 'A' }), []));

await check('spasi di ujung tidak dihitung sebagai perubahan', () =>
  eq(ringkasPerubahan('feature', { title: 'A' }, { title: ' A ' }), []));

/* --------------------------------------------------- pipeline/status.js */

// Laporan kesiapan. Yang diuji di sini adalah satu hal: apakah plan yang BELUM
// beres benar-benar terbaca sebagai belum beres. Sebuah plan yang berhenti di
// gerbang Audit tetap bisa diekspor jadi .zip 41,9 KB yang tampak lengkap —
// isinya nol task dan empat pertentangan yang belum diputuskan.

head('membaca temuan audit');

const AUDIT = [
  '## Tabel Silang',
  '',
  '| Fitur | Halaman |',
  '|---|---|',
  '| Katalog menu | /kasir |',
  '',
  '## Temuan',
  '',
  '### 1. [BLOCKER] Keputusan teknis melarang layar stok, PRD menjadikannya MUST',
  '',
  'Dokumen saling bertentangan.',
  '',
  'Dampak: agent akan membangun barang yang salah.',
  '',
  '### 2. [WARN] Pohon folder tidak memuat empat folder yang dipakai PRD',
  '',
  'Daftar folder tidak lengkap.',
  '',
  'Dampak: bootstrap.dart tidak dibuat.',
  ''
].join('\n');

await check('temuan terbaca berikut tingkat keparahannya', () => {
  const f = parseFindings(AUDIT);
  return f.length === 2 && f[0].severity === 'BLOCKER' && f[1].severity === 'WARN' ? true : JSON.stringify(f);
});

await check('nomor dan judul terbaca apa adanya', () => {
  const f = parseFindings(AUDIT)[0];
  return f.no === 1 && /melarang layar stok/.test(f.title) ? true : JSON.stringify(f);
});

// "Dampak" adalah kalimat yang menentukan urutan pengerjaan, jadi ia dipisah
// supaya bisa ditampilkan tanpa memaksa pengguna membaca seluruh badan temuan.
await check('kalimat dampak dipisah dari badan temuan', () => {
  const f = parseFindings(AUDIT)[0];
  return /membangun barang yang salah/.test(f.impact) ? true : `impact=${f.impact}`;
});

await check('badan temuan berhenti di temuan berikutnya', () => {
  const f = parseFindings(AUDIT)[0];
  return !/Pohon folder/.test(f.body) ? true : f.body;
});

await check('tabel silang di atas Temuan tidak ikut terbaca', () => eq(parseFindings(AUDIT).length, 2));

await check('dokumen kosong menghasilkan daftar kosong', () => eq(parseFindings(''), []));

head('keputusan yang menggantung');

await check('penanda BELUM DIPUTUSKAN terkumpul', () => {
  const d = openDecisions('- `bahan` | BELUM DIPUTUSKAN — wajib ditanyakan\n- biasa saja\n- isi seed BELUM DIPUTUSKAN');
  return d.length === 2 ? true : JSON.stringify(d);
});

await check('baris kembar tidak dihitung dua kali', () =>
  eq(openDecisions('x BELUM DIPUTUSKAN\nx BELUM DIPUTUSKAN').length, 1));

// Dua jenis yang sangat berbeda memakai penanda yang sama. Menyamakan keduanya
// menghasilkan daftar 39 baris yang tidak ada yang membacanya sampai habis.
await check('baris yang menahan sebuah berkas ditandai mendesak', () => {
  const d = openDecisions('- pesan | BELUM DIPUTUSKAN, wajib ditanyakan sebelum stok_page.dart ditulis');
  return d[0]?.mendesak === true ? true : JSON.stringify(d);
});

await check('catatan di luar cakupan tidak ditandai mendesak', () => {
  const d = openDecisions('- Di luar cakupan fitur ini: pajak, diskon. Semua BELUM DIPUTUSKAN.');
  return d[0]?.mendesak === false ? true : JSON.stringify(d);
});

await check('baris tabel dengan penanda dihitung mendesak', () => {
  const d = openDecisions('| seed_tulis | BELUM DIPUTUSKAN | /error | false |');
  return d[0]?.mendesak === true ? true : JSON.stringify(d);
});

head('vonis kesiapan');

const STAGE_SIAP = [
  { id: 'brief', title: 'Brief', status: 'locked' },
  { id: 'tasks', title: 'Task', status: 'locked' }
];

await check('plan tanpa blocker dan punya task dinyatakan siap', () => {
  const md = buildStatus({
    stages: STAGE_SIAP,
    findings: [],
    counts: { features: 3, subfeatures: 5, tasks: 12, done: 0 },
    tasksBerverifikasi: 12
  });
  return /## SIAP DIKERJAKAN/.test(md) ? true : md.slice(0, 200);
});

// Tahap terkunci yang masukannya sudah berubah bukan tahap yang selesai — ia
// tahap yang kebetulan belum diperiksa ulang. Terukur pada plan nyata: `flows`
// dan `design` duduk sebagai locked SEKALIGUS basi, dan plan tetap melaju.
await check('plan dengan tahap basi dinyatakan belum siap', () => {
  const md = buildStatus({
    stages: [
      { id: 'brief', title: 'Brief', status: 'locked' },
      { id: 'tasks', title: 'Task', status: 'locked', stale: true }
    ],
    findings: [],
    counts: { features: 3, subfeatures: 5, tasks: 12, done: 0 },
    tasksBerverifikasi: 12
  });
  return /## BELUM SIAP DIKERJAKAN/.test(md) && /ditandai basi/.test(md) ? true : md.slice(0, 300);
});

await check('tahap basi disebut namanya di bagian "Yang menghalangi"', () => {
  const md = buildStatus({
    stages: [
      { id: 'brief', title: 'Brief', status: 'locked' },
      { id: 'tasks', title: 'Task', status: 'locked', stale: true }
    ],
    findings: [],
    counts: { tasks: 5 }
  });
  const bagian = md.split('### Yang menghalangi')[1]?.split('##')[0] || '';
  return /Task/.test(bagian) ? true : `dapat: ${bagian.slice(0, 200)}`;
});

// Daftar task yang terpotong di ekornya kehilangan Verifikasi dan Acceptance
// criteria task terakhirnya, dan sebelumnya itu tetap dinyatakan SIAP.
await check('plan dengan tahap yang jawabannya terpotong dinyatakan belum siap', () => {
  const md = buildStatus({
    stages: [
      { id: 'brief', title: 'Brief', status: 'locked' },
      { id: 'tasks', title: 'Task', status: 'locked', truncated: true }
    ],
    findings: [],
    counts: { features: 3, subfeatures: 5, tasks: 12, done: 0 },
    tasksBerverifikasi: 12
  });
  return /## BELUM SIAP DIKERJAKAN/.test(md) && /terpotong batas panjang/.test(md) ? true : md.slice(0, 300);
});

await check('tahap sehat dan tidak basi tetap boleh dinyatakan siap', () => {
  const md = buildStatus({
    stages: [
      { id: 'brief', title: 'Brief', status: 'locked', stale: false, truncated: false },
      { id: 'tasks', title: 'Task', status: 'locked', stale: false, truncated: false }
    ],
    findings: [],
    counts: { features: 3, subfeatures: 5, tasks: 12, done: 0 },
    tasksBerverifikasi: 12
  });
  return /## SIAP DIKERJAKAN/.test(md) ? true : md.slice(0, 200);
});

// Inilah yang paling penting: plan yang berhenti di gerbang audit TIDAK boleh
// terbaca sebagai siap, sekalipun dokumennya tebal dan .zip-nya valid.
await check('plan dengan temuan BLOCKER dinyatakan belum siap', () => {
  const md = buildStatus({
    stages: STAGE_SIAP,
    findings: parseFindings(AUDIT),
    counts: { features: 14, subfeatures: 3, tasks: 20, done: 0 }
  });
  return /## BELUM SIAP DIKERJAKAN/.test(md) && /Jangan mulai menulis kode/.test(md) ? true : md.slice(0, 300);
});

await check('plan tanpa satu task pun dinyatakan belum siap', () => {
  const md = buildStatus({ stages: STAGE_SIAP, findings: [], counts: { features: 14, tasks: 0 } });
  return /BELUM SIAP/.test(md) && /Belum ada satu task pun/.test(md) ? true : md.slice(0, 300);
});

await check('tahap yang belum terkunci disebut namanya', () => {
  const md = buildStatus({
    stages: [...STAGE_SIAP, { id: 'audit', title: 'Audit', status: 'todo' }],
    findings: [],
    counts: { tasks: 5 }
  });
  return /Audit/.test(md) && /belum terkunci/.test(md) ? true : md.slice(0, 400);
});

await check('judul tiap temuan BLOCKER ikut tertulis', () => {
  const md = buildStatus({ stages: STAGE_SIAP, findings: parseFindings(AUDIT), counts: { tasks: 3 } });
  return /melarang layar stok/.test(md) ? true : 'judul temuan tidak muncul';
});

await check('temuan WARN tidak ikut menahan vonis', () => {
  const md = buildStatus({
    stages: STAGE_SIAP,
    findings: parseFindings(AUDIT).filter((f) => f.severity === 'WARN'),
    counts: { tasks: 3 }
  });
  return /## SIAP DIKERJAKAN/.test(md) ? true : md.slice(0, 200);
});

await check('keputusan yang menahan berkas tampil di bagiannya sendiri', () => {
  const md = buildStatus({
    stages: STAGE_SIAP,
    findings: [],
    counts: { tasks: 3 },
    keputusan: openDecisions('| pesan | BELUM DIPUTUSKAN, wajib ditanyakan sebelum layar ditulis |')
  });
  return /Menghentikan penulisan berkas/.test(md) ? true : md.slice(0, 400);
});

await check('catatan di luar cakupan tidak ikut menakut-nakuti', () => {
  const md = buildStatus({
    stages: STAGE_SIAP,
    findings: [],
    counts: { tasks: 3 },
    keputusan: openDecisions('- Di luar cakupan fitur ini: pajak. BELUM DIPUTUSKAN.')
  });
  return /Disebut tapi tidak menghalangi/.test(md) && !/Menghentikan penulisan/.test(md) ? true : md.slice(0, 500);
});

// Petunjuknya berbeda tergantung vonis: plan siap diarahkan ke tasks.json, plan
// belum siap diarahkan untuk BERHENTI. Menyamakan keduanya membuat berkas ini
// tidak berguna justru pada kasus yang paling perlu dijaga.
await check('petunjuk untuk agent mengikuti vonisnya', () => {
  const siap = buildStatus({ stages: STAGE_SIAP, findings: [], counts: { tasks: 3 } });
  const belum = buildStatus({ stages: STAGE_SIAP, findings: parseFindings(AUDIT), counts: { tasks: 3 } });
  return /docs\/tasks.json/.test(siap) && /\*\*Berhenti\.\*\*/.test(belum) ? true : 'petunjuk sama saja';
});

await check('plan kosong tidak melempar', () => typeof buildStatus() === 'string');

console.log(`\n${pass} lolos, ${fail} gagal\n`);
process.exit(fail ? 1 : 0);
