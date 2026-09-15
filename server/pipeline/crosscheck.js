// Pemeriksaan silang antar bagian dokumen, dihitung KODE.
//
// Bebas basis data dan jaringan supaya bisa diuji langsung di selftest.mjs —
// alasan yang sama seperti ears.js, lock.js, graph.js, dan change.js.
//
// ---------------------------------------------------------------------------
// Kenapa ada
//
// Tahap Audit diminta memeriksa tujuh hal sekaligus pada dokumen 90 ribu karakter,
// dan sebagian besar yang ia temukan ternyata BUKAN penilaian — melainkan selisih
// dua daftar. Pada uji nyata, empat pasang temuan [BLOCKER] berturut-turut berisi
// hal seperti ini:
//
//   "Migrasi 2025_01_15_092000_alter_users_table.php disebut di Skema Data tetapi
//    tidak ada di pohon Struktur Folder maupun di daftar berkas Keputusan Teknis."
//
// Itu `Set(A) \ Set(B)`. Menyerahkannya ke model punya tiga akibat yang terukur:
//
//   1. Temuannya TIDAK STABIL. Menjalankan ulang satu tahap mengundi ulang seluruh
//      bagiannya, jadi temuan A hilang dan temuan B lahir. Pada uji nyata gerbang
//      Audit menahan empat ronde berturut-turut dengan isi yang berbeda-beda:
//      2 -> 3 -> 2 -> 2 temuan, dan tidak pernah konvergen.
//   2. Promptnya jadi RAKSASA, dan tahap Audit adalah satu-satunya gerbang keras
//      di pipeline ini. Empat dari tujuh kali ia dijalankan, model kehabisan
//      anggaran token untuk berpikir dan membalas kosong.
//   3. Model MELEWATKAN sebagian. Rute `GET /`, `/pasien/cari`, dan
//      `/janji/opsi-dokter` ada di pohon folder tapi tidak di Daftar Halaman —
//      pelanggaran aturan keras yang ditulis prompt tahap Alur sendiri — dan tidak
//      satu pun ronde audit menyebutnya.
//
// Berkas ini mengambil alih bagian yang punya jawaban pasti, lalu menyerahkan
// hasilnya ke Audit SUDAH JADI — pola yang sama persis dengan laporanEars().
// Model tidak lagi disuruh mendeteksi; ia tinggal menilai seberapa berat.
// ---------------------------------------------------------------------------

import { readSection } from './documents.js';

/* ------------------------------------------------------------- pembantu */

const METODE = 'GET|POST|PUT|PATCH|DELETE';

/**
 * Samakan bentuk rute supaya perbandingannya adil.
 *
 * Nama parameter sengaja dinetralkan: `/janji/{appointment}/ubah` dan
 * `/janji/{id}/ubah` adalah rute yang sama, dan melaporkannya sebagai selisih
 * cuma menghasilkan derau yang membuat seluruh laporan ini diabaikan.
 */
export const normalRute = (metode, path) =>
  `${metode.toUpperCase()} ${String(path)
    .trim()
    .replace(/`/g, '')
    .replace(/\?.*$/, '')
    .replace(/\{[^}]*\}/g, '{}')
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, '{}')
    .replace(/\/+$/, '') || '/'}`;

/** Isi blok kode pertama di bawah sebuah heading. */
function blokKode(md, judul) {
  const re = new RegExp(`^#{2,4}\\s+${judul}\\s*$`, 'im');
  const m = re.exec(String(md || ''));
  if (!m) return '';
  const sisa = String(md).slice(m.index + m[0].length);
  const pagar = /```[a-z]*\n([\s\S]*?)```/.exec(sisa);
  return pagar ? pagar[1] : '';
}

/** Baris tabel markdown jadi array kolom, tanpa baris pemisah. */
function barisTabel(md) {
  return String(md || '')
    .split('\n')
    .filter((l) => l.trim().startsWith('|') && !/^\s*\|[\s|:-]+\|\s*$/.test(l))
    .map((l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()))
    .filter((c) => c.length > 1);
}

/** Ambil satu bagian "## Judul"/"### Judul" beserta isinya, tanpa headingnya. */
function ambilBagian(md, judul) {
  const teks = String(md || '');
  const re = new RegExp(`^(#{2,4})\\s+${judul}\\s*$`, 'im');
  const m = re.exec(teks);
  if (!m) return '';
  const level = m[1].length;
  const sisa = teks.slice(m.index + m[0].length);
  const berikut = new RegExp(`^#{1,${level}}\\s+`, 'm').exec(sisa);
  return (berikut ? sisa.slice(0, berikut.index) : sisa).trim();
}

/* ---------------------------------------------------------------- rute */

/**
 * Bagian PRD, dengan jatuh balik ke seluruh dokumen kalau penandanya tidak ada.
 *
 * Penanda <!-- rancang:contract --> bisa hilang secara sah: buildCtx() menjalankan
 * stripMarkers() sebelum mengirim PRD ke prompt. Tanpa jatuh balik ini, seluruh
 * pemeriksaan membalas kosong TANPA satu pun error — dan kekosongan itu terbaca
 * sebagai "tidak ada selisih", yaitu kebalikan dari kebenarannya. Kegagalan senyap
 * yang memihak ke arah yang salah adalah yang paling mahal.
 */
const bagian = (prd, nama) => readSection(prd, nama) || String(prd || '');

/** Rute yang ditulis sebagai komentar di pohon Struktur Folder. */
export function ruteDiPohon(prd) {
  const pohon = blokKode(bagian(prd, 'flows'), 'Struktur Folder');
  const out = new Set();
  const re = new RegExp(`(${METODE})\\s+(/[^\\s,;)]*)`, 'g');
  for (const baris of pohon.split('\n')) {
    const komentar = baris.indexOf('#');
    if (komentar === -1) continue;
    let m;
    const sisa = baris.slice(komentar);
    while ((m = re.exec(sisa))) out.add(normalRute(m[1], m[2]));
  }
  return out;
}

/** Rute pada tabel Endpoint di Kontrak Teknis. */
export function ruteDiKontrak(prd) {
  const kontrak = bagian(prd, 'contract');
  const blok = ambilBagian(kontrak, 'Endpoint') || kontrak;
  const out = new Set();
  for (const kolom of barisTabel(blok)) {
    const metode = kolom[0].replace(/`/g, '').trim().toUpperCase();
    const path = kolom[1]?.replace(/`/g, '').trim();
    if (!new RegExp(`^(${METODE})$`).test(metode) || !path || !path.startsWith('/')) continue;
    out.add(normalRute(metode, path));
  }
  return out;
}

/**
 * Kalimat yang justru menyatakan sesuatu SENGAJA tidak ada.
 *
 * Ini penyaring yang menentukan apakah laporan ini dibaca atau diabaikan. Pada
 * PRD nyata, empat dari lima "selisih" yang ditemukan versi pertama berkas ini
 * ternyata kalimat seperti "Berkas yang wajib dihapus setelah breeze:install"
 * dan "Relasi yang sengaja tidak ada: `appointments.branch_id`". Melaporkannya
 * sebagai pelanggaran membuat seluruh daftar kehilangan wibawa, dan model yang
 * menerimanya belajar bahwa daftar ini boleh tidak dipercaya.
 */
const KONTEKS_NEGATIF =
  /dihapus|hapus\b|sengaja\s+\*{0,2}tidak|tidak\s+(?:ada|dipakai|memakai|digunakan|dibuat|dirender|perlu|resmi)|jangan\s+dibuat|dibuang|bukan\s+rute|tanpa\s+rute|di\s+luar\s+cakupan|tidak\s+lagi/i;

/**
 * Judul bagian yang seluruh isinya membicarakan hal yang TIDAK dibangun.
 *
 * Penyaring tingkat bagian, bukan tingkat baris. "Hal yang sengaja tidak dipakai"
 * di dokumen Stack berisi daftar pustaka yang ditolak beserta alasannya — tiap
 * barisnya menyebut nama berkas dan pustaka yang memang tidak boleh ada di pohon.
 * Menyaring per baris melewatkannya, karena kalimatnya sendiri berbunyi positif
 * ("Berisiko ban nomor dan melanggar ToS Meta").
 */
const JUDUL_NEGATIF =
  /sengaja\s+tidak\s+dipakai|yang\s+ku?potong|di\s+luar\s+cakupan|tidak\s+dibuat|belum\s+bisa\s+diputuskan|opsi\s+yang\s+dipertimbangkan/i;

/** Buang bagian-bagian yang memang membicarakan hal yang tidak dibangun. */
function buangBagianNegatif(md) {
  const baris = String(md || '').split('\n');
  const keluar = [];
  let buang = 0; // level heading yang sedang dibuang, 0 = tidak membuang

  for (const b of baris) {
    const h = /^(#{1,6})\s+(.+?)\s*$/.exec(b);
    if (h) {
      const level = h[1].length;
      if (buang && level <= buang) buang = 0; // bagian negatifnya sudah selesai
      if (!buang && JUDUL_NEGATIF.test(h[2])) {
        buang = level;
        continue;
      }
    }
    if (!buang) keluar.push(b);
  }
  return keluar.join('\n');
}

/** Pola penamaan, bukan berkas: `YYYY_MM_DD_...`, `*.spec.ts`, `<nama>.php`. */
const POLA_BUKAN_BERKAS = /YYYY|MM_DD|HHMMSS|snake_case|[<>*]|\.{3}|\{|\}/;

/** Rute pada tabel Daftar Halaman. Halaman yang memang tanpa rute dilewati. */
export function ruteDiDaftarHalaman(prd) {
  const blok = ambilBagian(bagian(prd, 'flows'), 'Daftar Halaman');
  const out = new Set();
  for (const kolom of barisTabel(blok)) {
    if (/^halaman$/i.test(kolom[0])) continue;
    const sel = kolom[1] || '';
    // "tanpa rute — dirender dari `resources/views/errors/403.blade.php`" bukan rute.
    if (KONTEKS_NEGATIF.test(sel)) continue;
    const m = new RegExp(`(${METODE})?\\s*\`?(/[^\\s\`,;)]*)`).exec(sel);
    if (!m) continue;
    out.add(normalRute(m[1] || 'GET', m[2]));
  }
  return out;
}

/* --------------------------------------------------------------- berkas */

const EKSTENSI =
  'blade\\.php|php|tsx?|jsx?|mjs|cjs|vue|svelte|astro|py|go|rb|rs|java|kt|swift|sql|ya?ml|json|toml|ini|md|css|scss|sh|env|xml|conf|html?';

const BERKAS_RE = new RegExp(`[A-Za-z0-9_][A-Za-z0-9_.\\-/]*\\.(?:${EKSTENSI})\\b`, 'g');

/** Apakah sebuah rujukan bertitik sebenarnya nama berkas, bukan `tabel.kolom`. */
const berbauBerkas = (s) => new RegExp(`\\.(?:${EKSTENSI})$`, 'i').test(String(s));

const basename = (p) => String(p).split('/').pop();

/**
 * Nama berkas yang benar-benar digambar di pohon Struktur Folder.
 *
 * Dibandingkan sebagai basename, bukan path penuh: pohon menulis nama berkas di
 * daunnya sementara prosa sering menyebut path lengkap, dan memaksa keduanya sama
 * persis hanya melahirkan selisih palsu.
 */
export function berkasDiPohon(prd) {
  const pohon = blokKode(bagian(prd, 'flows'), 'Struktur Folder');
  const out = new Set();
  for (const baris of pohon.split('\n')) {
    // Komentar di kanan '#' menjelaskan berkasnya, bukan mendaftarkan berkas baru.
    const inti = baris.split('#')[0];
    for (const m of inti.matchAll(BERKAS_RE)) out.add(basename(m[0]));
  }
  return out;
}

/**
 * Nama berkas yang DISEBUT di dalam prosa, hanya yang ditulis di dalam backtick.
 *
 * Dua batas disengaja, dan keduanya soal presisi:
 *
 *   Backtick — tanpanya, kalimat biasa yang kebetulan memuat titik ikut tertangkap.
 *   Baris    — konteks kalimatnya ikut dibaca, supaya "Berkas yang wajib dihapus
 *              setelah breeze:install: `resources/views/welcome.blade.php`" tidak
 *              dilaporkan sebagai berkas hilang. Ia memang harus hilang.
 */
export function berkasDisebut(...teks) {
  const out = new Map(); // basename -> tulisan aslinya
  for (const t of teks) {
    for (const baris of buangBagianNegatif(t).split('\n')) {
      if (KONTEKS_NEGATIF.test(baris)) continue;
      for (const kode of baris.matchAll(/`([^`\n]+)`/g)) {
        // Isi backtick yang memuat glob atau tempat-isian adalah POLA penamaan,
        // bukan berkas yang harus ada: `database/migrations/YYYY_MM_DD_*.php`.
        if (POLA_BUKAN_BERKAS.test(kode[1])) continue;
        for (const m of kode[1].matchAll(BERKAS_RE)) {
          const b = basename(m[0]);
          if (POLA_BUKAN_BERKAS.test(b)) continue;
          if (!out.has(b)) out.set(b, m[0]);
        }
      }
    }
  }
  return out;
}

/* ----------------------------------------------------------- tabel data */

/** `{ nama_tabel: Set(kolom) }` dari bagian Skema Data. */
export function tabelDiSkema(prd) {
  const skema = bagian(prd, 'schema');
  const out = new Map();
  if (!skema.trim()) return out;

  const re = /^###\s+([a-z_][a-z0-9_]*)\s*$/gim;
  const posisi = [];
  let m;
  while ((m = re.exec(skema))) posisi.push({ nama: m[1], at: m.index + m[0].length });

  for (const [i, p] of posisi.entries()) {
    const blok = skema.slice(p.at, posisi[i + 1]?.at ?? skema.length);
    const baris = barisTabel(blok);
    // Pembeda tabel definisi kolom: kepala kolom pertamanya bernama "Kolom".
    // Tanpa penyaring ini, "Relasi", "Diagram", dan "Aturan Akses" ikut terdaftar.
    if (!baris.length || baris[0][0].toLowerCase() !== 'kolom') continue;
    const kolom = new Set(
      baris
        .slice(1)
        .map((c) => c[0].replace(/`/g, '').trim())
        .filter((c) => /^[a-z_][a-z0-9_]*$/i.test(c))
    );
    if (kolom.size) out.set(p.nama, kolom);
  }
  return out;
}

/**
 * Rujukan berbentuk `tabel.kolom` di mana pun di dalam PRD.
 *
 * Hanya bentuk bertitik yang diambil, dan hanya di dalam backtick. Itu satu-satunya
 * bentuk yang tidak ambigu: `appointments.reminder_sent_at` pasti menunjuk kolom,
 * sementara kata "appointments" sendirian bisa berarti apa saja.
 */
export function rujukanKolom(prd) {
  const out = new Map(); // "tabel.kolom" -> jumlah
  for (const baris of String(prd || '').split('\n')) {
    // "Relasi yang sengaja tidak ada: `appointments.branch_id`" adalah keputusan,
    // bukan kolom yang lupa didefinisikan.
    if (KONTEKS_NEGATIF.test(baris)) continue;
    for (const kode of baris.matchAll(/`([^`\n]+)`/g)) {
      const isi = kode[1];
      for (const m of isi.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b/g)) {
        // `public/sw.js` dan `schedule.blade.php` adalah berkas.
        if (berbauBerkas(m[0]) || berbauBerkas(isi)) continue;
        // `caches.delete('clinic-v1')` adalah panggilan metode. Kurung buka tepat
        // sesudahnya membedakannya dari kolom, dan tidak ada kolom yang diikuti '('.
        if (isi[m.index + m[0].length] === '(') continue;
        out.set(`${m[1]}.${m[2]}`, (out.get(`${m[1]}.${m[2]}`) || 0) + 1);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------- pemeriksaan */

const potong = (arr, n = 8) =>
  arr.length > n ? [...arr.slice(0, n), `…dan ${arr.length - n} lagi`] : arr;

/**
 * Jalankan seluruh pemeriksaan silang.
 *
 * Tiap temuan membawa `id` yang stabil supaya bisa dibandingkan antar ronde —
 * itulah yang membuat laporan ini berguna: pengguna bisa tahu temuan mana yang
 * benar-benar hilang karena diperbaiki, bukan karena undian model berubah.
 */
export function crosscheck({ prd = '', stack = '' } = {}) {
  const temuan = [];
  const lapor = (id, judul, butir, saran) => {
    if (butir.length) temuan.push({ id, judul, butir: potong(butir), jumlah: butir.length, saran });
  };

  /* 1. Pohon folder vs tabel Endpoint. Prompt tahap Alur menyebut ini aturan
        keras: pohon folder WAJIB menghasilkan persis rute di Daftar Halaman. */
  const pohon = ruteDiPohon(prd);
  const kontrak = ruteDiKontrak(prd);
  if (pohon.size && kontrak.size) {
    lapor(
      'rute-pohon-tanpa-endpoint',
      'Rute ditulis di pohon Struktur Folder tapi tidak ada di tabel Endpoint',
      [...pohon].filter((r) => !kontrak.has(r)),
      'Tambahkan barisnya di tabel Endpoint, atau hapus anotasinya dari pohon.'
    );
    lapor(
      'endpoint-tanpa-berkas',
      'Endpoint terdaftar di Kontrak Teknis tapi tidak ada berkas yang menanganinya di pohon',
      // Berkas statis (`/offline.html`, `/sw.js`) memang tidak punya controller,
      // jadi ia tidak pernah diberi anotasi rute di pohon. Melaporkannya salah.
      [...kontrak].filter((r) => !pohon.has(r) && !berbauBerkas(r)),
      'Sebutkan rute itu sebagai komentar pada berkas controller/route yang menanganinya.'
    );
  }

  /* 2. Daftar Halaman vs tabel Endpoint. */
  const halaman = ruteDiDaftarHalaman(prd);
  if (halaman.size && kontrak.size) {
    lapor(
      'halaman-tanpa-endpoint',
      'Halaman punya rute di Daftar Halaman tapi rutenya tidak ada di tabel Endpoint',
      [...halaman].filter((r) => !kontrak.has(r)),
      'Setiap halaman yang bisa dibuka harus punya endpoint yang merendernya.'
    );
  }

  /* 3. Berkas yang disebut tapi tidak pernah digambar. Dua blocker pada uji nyata
        persis jenis ini, dan keduanya menyangkut berkas migrasi. */
  const digambar = berkasDiPohon(prd);
  const disebut = berkasDisebut(prd, stack);
  if (digambar.size) {
    const hilang = [...disebut.entries()]
      .filter(([b]) => !digambar.has(b))
      .map(([, asli]) => asli);
    lapor(
      'berkas-disebut-tak-digambar',
      'Berkas disebut di dokumen tapi tidak ada di pohon Struktur Folder',
      hilang,
      'Tambahkan berkasnya ke pohon, atau berhenti menyebut nama berkas yang tidak akan dibuat.'
    );
  }

  /* 4. Kolom yang dirujuk tapi tidak pernah didefinisikan. */
  const skema = tabelDiSkema(prd);
  if (skema.size) {
    // HANYA rujukan yang tabelnya benar-benar ada di Skema Data. Sisi sebaliknya —
    // menebak apakah `branch.name` "mirip" tabel `branches` — sudah dicoba dan
    // hasilnya 14 butir yang seluruhnya salah: itu variabel view Blade, bukan kolom.
    // Tebakan kemiripan tidak punya jawaban pasti, jadi ia bukan urusan berkas ini.
    const kolomTakDikenal = [];
    for (const [ref] of rujukanKolom(prd)) {
      const [t, k] = ref.split('.');
      if (!skema.has(t)) continue;
      if (!skema.get(t).has(k)) kolomTakDikenal.push(ref);
    }
    lapor(
      'kolom-tak-dikenal',
      'Kolom dirujuk dengan bentuk `tabel.kolom` tapi tidak ada di tabel itu di Skema Data',
      kolomTakDikenal,
      'Perbaiki nama kolomnya, atau tambahkan kolom itu ke tabelnya di Skema Data.'
    );
  }

  /* 5. Halaman yang tidak dipakai alur mana pun. */
  const blokHalaman = ambilBagian(bagian(prd, 'flows'), 'Daftar Halaman');
  const yatim = [];
  for (const kolom of barisTabel(blokHalaman)) {
    if (/^halaman$/i.test(kolom[0])) continue;
    const alur = (kolom[3] || '').replace(/[—-]/g, '').trim();
    if (!alur) yatim.push(kolom[0].replace(/`/g, '').trim());
  }
  lapor(
    'halaman-tanpa-alur',
    'Halaman tidak disebut di alur mana pun',
    yatim,
    'Sebutkan halaman itu di salah satu alur, atau buang dari Daftar Halaman.'
  );

  return {
    temuan,
    ringkas: {
      rutePohon: pohon.size,
      ruteKontrak: kontrak.size,
      ruteHalaman: halaman.size,
      berkasPohon: digambar.size,
      berkasDisebut: disebut.size,
      tabel: skema.size
    }
  };
}

/**
 * Laporan siap tempel untuk prompt tahap Audit.
 *
 * Bentuknya sengaja meniru laporanEars(): sudah dihitung, jangan dihitung ulang,
 * tugas model tinggal menilai beratnya. Itu yang membuat temuan jenis ini berhenti
 * berayun tiap kali sebuah tahap dijalankan ulang.
 */
export function laporanSilang({ prd = '', stack = '' } = {}) {
  const { temuan, ringkas } = crosscheck({ prd, stack });
  if (!ringkas.ruteKontrak && !ringkas.tabel) return '';

  if (!temuan.length) {
    return [
      'PEMERIKSAAN SILANG ANTAR BAGIAN (otomatis, sudah dihitung — jangan hitung ulang):',
      `${ringkas.ruteKontrak} endpoint, ${ringkas.ruteHalaman} halaman, ${ringkas.berkasPohon} berkas, ` +
        `${ringkas.tabel} tabel diperiksa silang. Tidak ada selisih.`,
      'Jangan mengarang temuan untuk kategori ini.'
    ].join('\n');
  }

  const baris = [
    'PEMERIKSAAN SILANG ANTAR BAGIAN (otomatis, sudah dihitung — JANGAN hitung ulang,',
    'jangan menambah butir yang tidak ada di daftar ini, dan jangan melewatkan satu pun).',
    'Tugasmu menilai seberapa berat akibatnya bagi coding agent, bukan mendeteksinya.',
    ''
  ];
  for (const t of temuan) {
    baris.push(`${t.judul} (${t.jumlah}):`);
    for (const b of t.butir) baris.push(`  - ${b}`);
    baris.push('');
  }
  return baris.join('\n').trimEnd();
}
