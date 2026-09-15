// Analisis dampak sebuah permintaan perubahan pada plan yang sudah selesai.
//
// Bebas basis data dan jaringan supaya bisa diuji langsung di selftest.mjs —
// alasan yang sama seperti llm/chain.js, lib/net.js, pipeline/ears.js, dan
// pipeline/repo.js.
//
// ---------------------------------------------------------------------------
// Masalah yang diselesaikan
//
// Membuka kunci sebuah tahap menurunkan SELURUH tahap sesudahnya jadi draf.
// Itu benar sebagai perlindungan — begitu masukannya berubah, hasil di bawahnya
// tidak bisa dipercaya lagi — tapi terlalu tumpul untuk pemakaian sehari-hari:
// mengubah satu keputusan di tahap 4 memaksa mengulang tujuh tahap, dan tujuh
// tahap itu memakan waktu belasan menit sekalipun modelnya gratis.
//
// Akibatnya, iterasi kedua sebuah proyek jadi lebih mahal daripada membuat plan
// baru dari nol — dan itu justru yang paling sering dibutuhkan.
//
// Pemisahan yang dipakai di sini:
//   MODEL menentukan tahap mana yang harus DISUNTING untuk mewujudkan permintaan.
//          Itu pertanyaan penilaian, dan tidak punya jawaban pasti.
//   KODE  menentukan tahap mana yang jadi basi karenanya. Itu murni turunan dari
//          dokumen apa yang dibaca tiap tahap, dan punya jawaban pasti.
//
// Pola yang sama dengan lock.js dan ears.js: yang bisa dipastikan, dipastikan.
// ---------------------------------------------------------------------------

/**
 * Dokumen yang DITULIS tiap tahap.
 *
 * Sengaja dideklarasikan di sini, bukan diturunkan dari prompts.js. Menurunkannya
 * dengan membaca sumber `first(ctx)` pernah dicoba dan hasilnya salah untuk dua
 * tahap sekaligus — regexnya melewatkan agentkit dan salah membaca stackNote
 * sebagai stack. Ketergantungan yang menentukan sepuluh menit kerja orang tidak
 * boleh bergantung pada tebakan regex.
 */
export const MENULIS = {
  interrogate: ['transcript'],
  brief: ['brief'],
  stack: ['stack'],
  // Tahap 4 sampai 7 menulis ke SATU berkas PRD, tapi masing-masing di dalam
  // penanda komentarnya sendiri — itu yang membuat satu tahap bisa dijalankan
  // ulang tanpa menimpa bagian lain. Dampaknya harus dimodelkan setajam itu juga.
  //
  // Memperlakukan PRD sebagai satu dokumen utuh sempat dicoba, dan hasilnya
  // lebih buruk daripada perilaku lama: mengubah Skema menandai Alur basi
  // padahal Alur ditulis LEBIH DULU dan tidak mungkin terpengaruh.
  features: ['prd:features'],
  flows: ['prd:flows'],
  schema: ['prd:schema'],
  contract: ['prd:contract'],
  design: ['design'],
  audit: ['audit'],
  tasks: ['tasks'],
  agentkit: ['agentkit']
};

/** Seluruh bagian PRD, dibaca tahap-tahap sesudah tahap 7. */
const PRD_SEMUA = ['prd:features', 'prd:flows', 'prd:schema', 'prd:contract'];

/**
 * Dokumen yang DIBACA tiap tahap.
 *
 * Tahap 4 sampai 7 menerima seluruh isi PRD yang ADA SAAT ITU, jadi masing-masing
 * hanya bergantung pada bagian yang ditulis sebelum gilirannya. Itulah yang
 * membuat perubahan di bagian belakang tidak menyeret bagian depan.
 *
 * Di mana ragu, lebih baik menandai berlebih. Kelebihan menandai membuang satu
 * kali jalan ulang; kekurangan menandai meninggalkan dokumen yang saling
 * bertentangan tanpa ada yang tahu.
 */
export const MEMBACA = {
  interrogate: [],
  brief: ['transcript'],
  stack: ['brief'],
  features: ['brief', 'stack'],
  flows: ['brief', 'stack', 'prd:features'],
  schema: ['stack', 'prd:features', 'prd:flows'],
  contract: ['stack', 'prd:features', 'prd:flows', 'prd:schema'],
  design: ['brief', 'stack', ...PRD_SEMUA],
  audit: ['brief', 'stack', ...PRD_SEMUA, 'design'],
  tasks: ['stack', ...PRD_SEMUA, 'audit'],
  agentkit: ['stack', ...PRD_SEMUA, 'tasks']
};

/** Urutan tahap. Dipakai supaya hasil analisis selalu keluar berurutan. */
export const URUTAN = Object.keys(MENULIS);

/**
 * Dokumen apa yang berubah kalau berkas ini ditulis ulang.
 *
 * `sections` hanya berarti untuk docs/02-prd.md. Kalau tidak disebut, seluruh
 * bagian PRD dianggap berubah — itu yang benar untuk sunting manual, karena
 * pengguna bisa menyentuh bagian mana pun di dalam satu kotak teks.
 */
export function dokumenDari(path, sections = null) {
  switch (path) {
    case 'docs/00-brief.md':
      return ['brief'];
    case 'docs/01-stack.md':
      return ['stack'];
    case 'docs/02-prd.md':
      return (sections?.length ? sections : ['features', 'flows', 'schema', 'contract']).map((s) => `prd:${s}`);
    case 'docs/03-tasks.md':
      return ['tasks'];
    case 'docs/04-audit.md':
      return ['audit'];
    case 'docs/06-design.md':
      return ['design'];
    case 'CLAUDE.md':
      return ['agentkit'];
    default:
      // docs/00-status.md, docs/07-lock.md, docs/08-rincian.md, docs/tasks.json,
      // docs/progress.md, docs/05-kickoff.md, AGENTS.md semuanya disusun KODE dari
      // basis data. Menandai apa pun basi karena berkas turunan berubah akan
      // memutar balik: ia berubah JUSTRU karena tahapnya baru saja dijalankan.
      return [];
  }
}

/**
 * Tahap mana yang jadi basi kalau sekumpulan DOKUMEN berubah langsung — bukan
 * karena sebuah tahap dijalankan ulang.
 *
 * Ini lubang yang ditutup: markStale() dulu hanya dipanggil dari alur "Minta
 * perubahan". Tiga jalur lain menulis PRD tanpa menandai apa pun —
 *
 *   - tambalan :::prd-patch dari tab Chat,
 *   - sunting manual di tab Dokumen (ada textarea dan tombol Simpan),
 *   - pemulihan versi lama.
 *
 * Akibatnya terukur: PRD berubah sementara Audit, Task, dan Aturan Agent tetap
 * terkunci dan tetap dianggap sejalan dengan PRD yang sudah bukan PRD itu lagi.
 * Ini persis kelas kegagalan yang berkas ini dibangun untuk mencegah, dan ketiga
 * jalur itu lewat di sampingnya.
 *
 * Tahap yang MENULIS dokumennya sendiri sengaja TIDAK ikut basi: setelah disunting
 * tangan, dokumen itulah kebenarannya. Yang tidak bisa dipercaya lagi adalah semua
 * yang membacanya.
 */
export function impactOfDocs(dokumen) {
  const berubahDoc = new Set((dokumen || []).filter(Boolean));
  if (!berubahDoc.size) return [];

  const basi = new Set();
  let lagi = true;
  while (lagi) {
    lagi = false;
    for (const tahap of URUTAN) {
      if (basi.has(tahap)) continue;
      if ((MEMBACA[tahap] || []).some((d) => berubahDoc.has(d))) {
        basi.add(tahap);
        for (const w of MENULIS[tahap] || []) berubahDoc.add(w);
        lagi = true;
      }
    }
  }
  return URUTAN.filter((t) => basi.has(t));
}

/** Buang apa pun yang bukan id tahap yang dikenal, tanpa duplikat. */
export function normalizeEntry(raw) {
  const daftar = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const bersih = [];
  for (const x of daftar) {
    const id = String(x || '').trim();
    if (URUTAN.includes(id) && !bersih.includes(id)) bersih.push(id);
  }
  return bersih.sort((a, b) => URUTAN.indexOf(a) - URUTAN.indexOf(b));
}

/**
 * Tahap mana saja yang jadi basi kalau tahap-tahap `masuk` disunting.
 *
 * Aturannya satu kalimat: sebuah tahap basi kalau ia MEMBACA dokumen yang
 * DITULIS tahap basi lainnya. Dijalankan berulang sampai tidak ada tambahan,
 * jadi rantai sepanjang apa pun ikut terbawa.
 *
 * Tahap yang jadi titik masuk ikut terhitung basi: ia memang harus dijalankan
 * ulang, itu intinya.
 *
 * @param {string[]} masuk id tahap yang akan disunting
 * @returns {string[]} seluruh tahap yang perlu dijalankan ulang, berurutan
 */
export function impactOf(masuk) {
  const basi = new Set(normalizeEntry(masuk));
  if (!basi.size) return [];

  let berubah = true;
  while (berubah) {
    berubah = false;

    // Dokumen yang isinya tidak bisa dipercaya lagi.
    const dokumenBasi = new Set();
    for (const tahap of basi) for (const d of MENULIS[tahap] || []) dokumenBasi.add(d);

    for (const tahap of URUTAN) {
      if (basi.has(tahap)) continue;
      if ((MEMBACA[tahap] || []).some((d) => dokumenBasi.has(d))) {
        basi.add(tahap);
        berubah = true;
      }
    }
  }

  return URUTAN.filter((t) => basi.has(t));
}

/**
 * Ringkasan yang bisa dibaca orang sebelum ia menyetujui perubahannya.
 *
 * Memisahkan "yang kamu minta diubah" dari "yang ikut terbawa" itu penting:
 * yang kedua adalah biaya yang tidak diminta, dan orang berhak melihatnya
 * sebelum memulai, bukan menemukannya di tengah jalan.
 */
export function impactSummary(masuk, judulTahap = {}) {
  const entry = normalizeEntry(masuk);
  const semua = impactOf(entry);
  const ikut = semua.filter((t) => !entry.includes(t));
  const nama = (id) => judulTahap[id] || id;

  return {
    entry,
    affected: semua,
    cascade: ikut,
    text: semua.length
      ? `${semua.length} tahap perlu dijalankan ulang: ${semua.map(nama).join(', ')}` +
        (ikut.length ? ` — ${ikut.length} di antaranya ikut terbawa karena membaca dokumen yang berubah.` : '.')
      : 'Tidak ada tahap yang terpengaruh.'
  };
}

/**
 * Apakah sebuah perubahan sudah selesai dikerjakan.
 * Selesai berarti tidak ada lagi tahap terdampak yang masih ditandai basi.
 */
export function isApplied(affected, stales) {
  const masihBasi = new Set(stales || []);
  return (affected || []).every((t) => !masihBasi.has(t));
}

/**
 * Tahap mana yang boleh dilepas dari status basi setelah `selesai` dijalankan
 * ulang dan ternyata menghasilkan dokumen yang SAMA PERSIS.
 *
 * Inilah satu-satunya hal di berkas ini yang benar-benar mengurangi pekerjaan.
 * Analisis dependensinya sendiri tidak: pipeline ini rantai lurus, jadi "semua
 * tahap sesudah N" dan "semua yang membaca keluaran N" kebetulan himpunan yang
 * sama persis — terukur identik untuk kesebelas tahap.
 *
 * Yang memang memotong rantai adalah kenyataan bahwa menjalankan ulang sebuah
 * tahap sering menghasilkan dokumen yang tidak berbeda sama sekali. Kalau
 * dokumennya tidak berubah, tahap yang cuma membacanya tidak punya alasan
 * dijalankan ulang — dan itu bisa dipastikan, bukan ditebak.
 *
 * Sebuah tahap dilepas kalau SELURUH alasan ia ditandai basi sudah hilang:
 * setiap dokumen basi yang ia baca kini ditulis tahap yang sudah selesai tanpa
 * perubahan. Tahap yang masih membaca dokumen dari tahap basi lain tetap basi.
 *
 * @param {string[]} basi       tahap yang masih ditandai basi
 * @param {string[]} tanpaUbah  tahap yang sudah dijalankan ulang dan hasilnya sama
 * @param {string[]} entry      tahap yang memang diminta disunting
 * @returns {string[]} tahap yang boleh dilepas dari status basi
 */
export function releasable(basi, tanpaUbah, entry = []) {
  const masihBasi = new Set(basi || []);
  const stabil = new Set(tanpaUbah || []);

  // Tanpa satu pun tahap yang TERBUKTI stabil, tidak ada yang boleh dilepas.
  //
  // Penjagaan ini bukan formalitas. Tanpa ia, memanggil fungsi ini di saat yang
  // salah melepas seluruh rantai sekaligus — dan akibatnya bukan sekadar salah
  // hitung, melainkan sebelas dokumen yang saling bertentangan tanpa satu pun
  // penanda bahwa ada yang perlu diperiksa.
  //
  // Pemanggilnya HANYA boleh memanggil ini setelah sebuah tahap dijalankan ulang
  // dan menghasilkan dokumen yang sama persis. Kalau hasilnya berubah, tahap itu
  // cukup dilepas sendiri dan yang di bawahnya tetap basi.
  if (!stabil.size) return [];

  // Titik masuk TIDAK PERNAH dilepas oleh fungsi ini.
  //
  // Ia basi karena kamu memang ingin mengubahnya, bukan karena masukannya
  // berubah — dan aturan di bawah hanya memeriksa masukan. Tanpa penjagaan ini,
  // memanggil fungsi ini sebelum satu tahap pun dijalankan melepas SELURUH
  // rantai: titik masuknya lolos karena masukannya memang masih utuh, lalu
  // sisanya ikut lolos di belakangnya.
  const titikMasuk = new Set(entry || []);

  // Dijalankan sampai tidak ada tambahan, bukan sekali lewat.
  //
  // Alasannya menentukan seberapa besar penghematannya: kalau tahap Fitur
  // dijalankan ulang dan hasilnya sama persis, maka masukan tahap Alur juga tidak
  // berubah — jadi keluaran Alur yang lama masih sah, dan begitu seterusnya
  // sampai ujung rantai. Sekali lewat hanya melepas satu tahap; sampai mapan
  // melepas kedelapan-delapannya.
  //
  // Ini BUKAN menebak bahwa modelnya akan menghasilkan hal yang sama. Ini
  // menyatakan bahwa tahap itu tidak perlu dijalankan sama sekali, karena tidak
  // ada satu pun masukannya yang berubah.
  const lepas = new Set();
  let berubah = true;

  while (berubah) {
    berubah = false;

    const dokumenRagu = new Set();
    for (const t of masihBasi) {
      if (stabil.has(t) || lepas.has(t)) continue;
      for (const d of MENULIS[t] || []) dokumenRagu.add(d);
    }

    for (const t of URUTAN) {
      if (!masihBasi.has(t) || stabil.has(t) || lepas.has(t) || titikMasuk.has(t)) continue;
      if (!(MEMBACA[t] || []).some((d) => dokumenRagu.has(d))) {
        lepas.add(t);
        berubah = true;
      }
    }
  }

  return URUTAN.filter((t) => lepas.has(t));
}
