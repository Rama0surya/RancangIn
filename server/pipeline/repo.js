// Ringkasan kode yang sudah ada, untuk plan yang menyasar repo berjalan.
//
// Bebas basis data, jaringan, dan filesystem supaya bisa diuji langsung di
// selftest.mjs — alasan yang sama seperti llm/chain.js, lib/net.js, dan
// pipeline/ears.js. Yang menyentuh filesystem adalah CLI di sisi pengguna;
// berkas ini hanya menerima hasilnya, memangkasnya, dan merangkainya jadi prompt.
//
// ---------------------------------------------------------------------------
// Kenapa ada
//
// Sampai sekarang satu-satunya masukan Rancang adalah satu paragraf ide, dan
// seluruh pipeline mengasumsikan proyek dimulai dari nol. Dipakai pada repo yang
// sudah jalan, hasilnya mengusulkan membangun ulang hal yang sudah ada, memilih
// stack yang bertabrakan dengan yang terpasang, dan menulis task yang menyebut
// berkas yang tidak pernah ada.
//
// Yang dibawa ke prompt bukan isi kode, melainkan BENTUKNYA: susunan folder,
// dependency yang terpasang, perintah yang tersedia, dan README. Itu cukup untuk
// membuat rencana yang menyambung, dan cukup kecil untuk muat di setiap tahap.
// ---------------------------------------------------------------------------

/**
 * Anggaran karakter untuk seluruh blok repo di dalam prompt.
 *
 * Blok ini ikut di SETIAP tahap, jadi biayanya dikali sebelas. 6.000 karakter
 * kira-kira 1.700 token — terasa, tapi jauh lebih murah daripada rencana yang
 * salah karena tidak tahu apa yang sudah ada.
 */
export const ANGGARAN = 6000;

/** Di atas ini, daftar berkas diringkas jadi ringkasan folder. */
const BATAS_DAFTAR_UTUH = 140;

/**
 * Berkas yang isinya ikut dibaca karena menyimpan keputusan, bukan logika.
 *
 * Dicocokkan dengan NAMA BERKAS-nya, di folder mana pun ia berada. Membatasi
 * pembacaan ke akar repo pernah membuat seluruh dependency Rancang sendiri tidak
 * terbaca: package.json di akarnya nol dependensi — servernya memang tanpa npm —
 * sementara React, Vite, dan Tailwind semuanya ada di web/package.json.
 */
export const MANIFEST = [
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'go.mod',
  'Cargo.toml',
  'composer.json',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'docker-compose.yml',
  'Dockerfile'
];

/**
 * Peta dependency ke label yang berarti bagi perencanaan.
 *
 * Sengaja pendek dan hanya berisi yang benar-benar mengubah bentuk rencana.
 * Dependency yang tidak dikenal TIDAK dibuang — ia tetap ikut sebagai nama apa
 * adanya, karena menebak "tidak penting" lebih berbahaya daripada sedikit derau.
 */
const PETA = [
  [/^react$/, 'React'],
  [/^vue$/, 'Vue'],
  [/^svelte$/, 'Svelte'],
  [/^next$/, 'Next.js'],
  [/^nuxt$/, 'Nuxt'],
  [/^@angular\/core$/, 'Angular'],
  [/^express$/, 'Express'],
  [/^fastify$/, 'Fastify'],
  [/^hono$/, 'Hono'],
  [/^@nestjs\/core$/, 'NestJS'],
  [/^django$/i, 'Django'],
  [/^flask$/i, 'Flask'],
  [/^fastapi$/i, 'FastAPI'],
  [/^laravel\/framework$/, 'Laravel'],
  [/^prisma$|^@prisma\/client$/, 'Prisma'],
  [/^drizzle-orm$/, 'Drizzle'],
  [/^knex$/, 'Knex'],
  [/^sequelize$/, 'Sequelize'],
  [/^mongoose$/, 'Mongoose'],
  [/^sqlalchemy$/i, 'SQLAlchemy'],
  [/^pg$|^postgres$/, 'PostgreSQL'],
  [/^mysql2?$/, 'MySQL'],
  [/^better-sqlite3$|^sqlite3$/, 'SQLite'],
  [/^mongodb$/, 'MongoDB'],
  [/^redis$|^ioredis$/, 'Redis'],
  [/^jest$/, 'Jest'],
  [/^vitest$/, 'Vitest'],
  [/^mocha$/, 'Mocha'],
  [/^pytest$/i, 'pytest'],
  [/^@playwright\/test$|^playwright$/, 'Playwright'],
  [/^cypress$/, 'Cypress'],
  [/^tailwindcss$/, 'Tailwind CSS'],
  [/^vite$/, 'Vite'],
  [/^webpack$/, 'webpack'],
  [/^typescript$/, 'TypeScript']
];

const potong = (s, n) => {
  const t = String(s ?? '');
  return t.length <= n ? t : t.slice(0, n).trimEnd() + '\n… (dipotong)';
};

/**
 * Rapikan hasil pindaian mentah dari CLI.
 * Dibuat tahan terhadap kiriman yang cacat: CLI bisa versi lama, atau tangan.
 */
export function normalizeScan(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};

  const files = (Array.isArray(r.files) ? r.files : [])
    .map((f) => ({
      path: String(f?.path || '').replace(/\\/g, '/').replace(/^\.?\//, ''),
      bytes: Number(f?.bytes) || 0
    }))
    .filter((f) => f.path && !f.path.startsWith('../'))
    .slice(0, 5000);

  // Kunci boleh berupa path (web/package.json), bukan cuma nama berkas. Yang
  // diperiksa nama berkasnya, dan jumlahnya dibatasi supaya monorepo besar tidak
  // menyeret puluhan manifest ke dalam prompt setiap tahap.
  const manifests = {};
  if (r.manifests && typeof r.manifests === 'object') {
    for (const [kunci, isi] of Object.entries(r.manifests)) {
      const bersih = String(kunci).replace(/\\/g, '/').replace(/^\.?\//, '');
      if (bersih.startsWith('../') || bersih.split('/').length > 4) continue;
      if (!MANIFEST.includes(bersih.split('/').pop())) continue;
      manifests[bersih] = potong(isi, 4000);
      if (Object.keys(manifests).length >= 12) break;
    }
  }

  return {
    root: String(r.root || '').slice(0, 120),
    files,
    manifests,
    readme: potong(r.readme, 2500),
    git: {
      branch: String(r.git?.branch || '').slice(0, 80),
      commit: String(r.git?.commit || '').slice(0, 40),
      remote: String(r.git?.remote || '').slice(0, 200)
    },
    scannedAt: new Date().toISOString()
  };
}

/** Dependency yang terbaca dari manifest, sudah diberi label kalau dikenal. */
export function dependencies(manifests = {}) {
  const nama = new Set();

  // Semua package.json di repo, bukan hanya yang di akar.
  for (const [kunci, isi] of Object.entries(manifests)) {
    if (!kunci.endsWith('package.json')) continue;
    try {
      const pkg = JSON.parse(isi);
      for (const blok of [pkg.dependencies, pkg.devDependencies]) {
        for (const d of Object.keys(blok || {})) nama.add(d);
      }
    } catch {
      // Satu manifest rusak tidak boleh menggagalkan pembacaan yang lain.
    }
  }

  for (const [kunci, isi] of Object.entries(manifests)) {
    if (!kunci.endsWith('requirements.txt')) continue;
    for (const baris of String(isi).split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9._-]+)/.exec(baris);
      if (m && !baris.trim().startsWith('#')) nama.add(m[1]);
    }
  }

  const dikenal = [];
  const lain = [];
  for (const d of nama) {
    const cocok = PETA.find(([pola]) => pola.test(d));
    if (cocok) {
      if (!dikenal.includes(cocok[1])) dikenal.push(cocok[1]);
    } else {
      lain.push(d);
    }
  }

  return { dikenal, lain: lain.sort().slice(0, 40), total: nama.size };
}

/**
 * Perintah yang tersedia, dibaca dari scripts di package.json.
 *
 * Yang di AKAR menang: itu perintah yang diketik orang. Skrip dari paket bersarang
 * ikut, diberi awalan path-nya, supaya perintah bernama sama tidak saling menimpa.
 */
export function scripts(manifests = {}) {
  const keluar = {};

  const baca = (isi) => {
    try {
      const pkg = JSON.parse(isi);
      return pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    } catch {
      return {};
    }
  };

  for (const [kunci, isi] of Object.entries(manifests)) {
    if (kunci === 'package.json') continue;
    if (!kunci.endsWith('package.json')) continue;
    const awalan = kunci.slice(0, -'package.json'.length);
    for (const [nama, perintah] of Object.entries(baca(isi))) keluar[awalan + nama] = perintah;
  }

  if (manifests['package.json']) {
    for (const [nama, perintah] of Object.entries(baca(manifests['package.json']))) keluar[nama] = perintah;
  }

  return keluar;
}

/** Sebaran bahasa berdasarkan ekstensi, diurut dari yang paling banyak berkasnya. */
export function bahasa(files = []) {
  const hitung = new Map();
  for (const f of files) {
    const m = /\.([A-Za-z0-9]+)$/.exec(f.path);
    if (!m) continue;
    const ext = m[1].toLowerCase();
    hitung.set(ext, (hitung.get(ext) || 0) + 1);
  }
  return [...hitung.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
}

/**
 * Susunan folder tingkat atas beserta jumlah berkasnya.
 * Dipakai kalau daftar berkas terlalu panjang untuk ditulis utuh.
 */
export function layout(files = [], batas = 30) {
  const hitung = new Map();
  for (const f of files) {
    const potongan = f.path.split('/');
    const kunci = potongan.length > 1 ? potongan[0] + '/' : '(akar)';
    hitung.set(kunci, (hitung.get(kunci) || 0) + 1);
  }
  return [...hitung.entries()].sort((a, b) => b[1] - a[1]).slice(0, batas);
}

/**
 * Blok prompt "kode yang sudah ada".
 *
 * Isinya dua bagian yang sama pentingnya: FAKTA tentang repo, dan ATURAN tentang
 * bagaimana fakta itu mengubah cara menulis dokumen. Tanpa bagian kedua, model
 * membaca daftar berkas lalu tetap menulis rencana seolah proyeknya baru — itu
 * terukur, bukan dugaan.
 */
export function repoBlock(scan) {
  if (!scan || !Array.isArray(scan.files) || !scan.files.length) return '';

  const dep = dependencies(scan.manifests);
  const skrip = scripts(scan.manifests);
  const bhs = bahasa(scan.files);

  const bagian = [];

  bagian.push('KODE YANG SUDAH ADA — plan ini menyasar repo yang sudah berjalan, bukan proyek baru.');
  bagian.push('');
  bagian.push('Aturan yang berlaku untuk seluruh dokumen di bawah:');
  bagian.push('- JANGAN merancang ulang yang sudah ada. Rencanakan PERUBAHAN terhadap keadaan ini.');
  bagian.push('- Stack yang terpasang di bawah sudah jadi keputusan. Usulkan tambahan HANYA kalau');
  bagian.push('  benar-benar tidak terhindarkan, dan sebutkan alasannya secara eksplisit.');
  bagian.push('- Sebut path berkas yang BENAR-BENAR ada di daftar ini. Dilarang mengarang path.');
  bagian.push('- Kalau sesuatu tidak terlihat di ringkasan ini, tulis "BELUM DIPUTUSKAN" atau minta');
  bagian.push('  diperiksa — jangan menganggapnya tidak ada.');
  bagian.push('');

  if (scan.root) bagian.push(`Repo: ${scan.root}${scan.git?.branch ? ` (cabang ${scan.git.branch})` : ''}`);
  bagian.push(`Jumlah berkas terpindai: ${scan.files.length}`);
  if (bhs.length) bagian.push(`Bahasa: ${bhs.map(([e, n]) => `${e} (${n})`).join(', ')}`);

  if (dep.dikenal.length) bagian.push(`Terpasang: ${dep.dikenal.join(', ')}`);
  if (dep.lain.length) bagian.push(`Dependency lain: ${dep.lain.join(', ')}`);

  const perintah = Object.entries(skrip).slice(0, 12);
  if (perintah.length) {
    bagian.push('');
    bagian.push('Perintah yang tersedia (pakai ini untuk verify, jangan mengarang yang lain):');
    for (const [nama, isi] of perintah) bagian.push(`  ${nama}: ${String(isi).slice(0, 110)}`);
  }

  // README ditaruh SEBELUM daftar berkas, dan daftar berkaslah yang dipangkas
  // kalau anggaran habis.
  //
  // Urutan sebaliknya sempat dipakai, dan akibatnya terukur: pada repo 95 berkas
  // bloknya mentok di batas anggaran tepat di tengah README, sehingga satu-satunya
  // keterangan tentang APA proyek ini dan kenapa ia dibangun begitu ikut terpotong.
  // Ekor daftar berkas jauh lebih murah dikorbankan — susunan foldernya sudah
  // terbaca dari bagian awal daftar.
  if (scan.readme && scan.readme.trim()) {
    bagian.push('');
    bagian.push('README:');
    bagian.push('"""');
    bagian.push(scan.readme.trim());
    bagian.push('"""');
  }

  const kepala = bagian.join('\n');
  const sisa = ANGGARAN - kepala.length - 60; // 60 disisakan untuk penanda potong

  const daftar = [];
  if (scan.files.length <= BATAS_DAFTAR_UTUH) {
    daftar.push('', 'Seluruh berkas:');
    for (const f of scan.files) daftar.push(`  ${f.path}`);
  } else {
    daftar.push('', 'Susunan folder (berkas terlalu banyak untuk ditulis satu per satu):');
    for (const [dir, n] of layout(scan.files)) daftar.push(`  ${dir.padEnd(28)} ${n} berkas`);
  }

  if (sisa <= 0) return kepala.slice(0, ANGGARAN);

  const teks = daftar.join('\n');
  if (teks.length <= sisa) return kepala + teks;

  // Dipotong di batas baris, bukan di tengah path: path separuh adalah path yang
  // salah, dan model tidak punya cara tahu bahwa ia separuh.
  const utuh = [];
  let panjang = 0;
  for (const b of daftar) {
    if (panjang + b.length + 1 > sisa) break;
    utuh.push(b);
    panjang += b.length + 1;
  }
  return kepala + utuh.join('\n') + '\n  … (daftar berkas dipotong)';
}

/** Ringkasan pendek untuk ditampilkan di antarmuka, bukan untuk prompt. */
export function repoSummary(scan) {
  if (!scan || !Array.isArray(scan.files) || !scan.files.length) return null;
  const dep = dependencies(scan.manifests);
  return {
    root: scan.root,
    files: scan.files.length,
    branch: scan.git?.branch || '',
    commit: scan.git?.commit || '',
    languages: bahasa(scan.files).slice(0, 5).map(([ext, n]) => ({ ext, n })),
    detected: dep.dikenal,
    scripts: Object.keys(scripts(scan.manifests)).slice(0, 12),
    scannedAt: scan.scannedAt || ''
  };
}
