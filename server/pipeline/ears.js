// Pemeriksa bentuk requirement pada bagian Fitur di PRD.
//
// Bebas basis data dan jaringan supaya bisa diuji langsung di selftest.mjs —
// alasan yang sama seperti llm/chain.js, lib/net.js, dan pipeline/graph.js.
//
// ---------------------------------------------------------------------------
// Kenapa bentuknya dipaksa
//
// "Kemampuan konkret" sebelumnya berupa prosa bebas. Prosa bebas punya satu
// masalah yang baru terasa saat coding agent mengerjakannya: ia tidak menyebut
// KAPAN sesuatu harus terjadi. "Pengguna bisa menambah produk" tidak memberi
// tahu apa pemicunya, apa yang wajib dilakukan sistem, dan bagaimana cara
// membuktikan kalau itu sudah benar.
//
// EARS (Easy Approach to Requirements Syntax) menutup itu dengan empat bentuk
// kalimat saja. Nilainya ada pada STRUKTURNYA — satu pemicu, satu kewajiban,
// satu perilaku — bukan pada kata kuncinya.
//
// Kata kuncinya sengaja bahasa Indonesia, bukan WHEN/WHILE/IF/SHALL yang jadi
// standar aslinya. Alasannya: ini kalimat utuh yang dibaca manusia, bukan label
// seperti MUST/SHOULD yang memang sudah dipakai apa adanya di dokumen ini.
// Kalimat separuh Inggris separuh Indonesia membuat pembacanya tersandung, dan
// coding agent sama sanggupnya membaca keduanya.
// ---------------------------------------------------------------------------

/** Empat bentuk yang diterima, beserta contohnya untuk dipakai di prompt. */
export const BENTUK = [
  {
    id: 'selalu',
    nama: 'Selalu berlaku',
    pola: /^SISTEM HARUS\s+\S/,
    contoh: 'SISTEM HARUS mencatat setiap perubahan stok beserta waktunya.'
  },
  {
    id: 'kejadian',
    nama: 'Dipicu kejadian',
    pola: /^KETIKA\s+.+?,\s*SISTEM HARUS\s+\S/,
    contoh: 'KETIKA kasir menekan Simpan pesanan, SISTEM HARUS mengurangi stok bahan sesuai resep.'
  },
  {
    id: 'keadaan',
    nama: 'Berlaku selama suatu keadaan',
    pola: /^SELAMA\s+.+?,\s*SISTEM HARUS\s+\S/,
    contoh: 'SELAMA koneksi ke server terputus, SISTEM HARUS menonaktifkan tombol Simpan pesanan.'
  },
  {
    id: 'kondisi',
    nama: 'Penanganan hal yang tidak diinginkan',
    pola: /^JIKA\s+.+?,\s*MAKA SISTEM HARUS\s+\S/,
    contoh: 'JIKA stok bahan tidak cukup, MAKA SISTEM HARUS menolak pesanan dan menyebut bahan yang kurang.'
  }
];

/** Potongan prompt yang menjelaskan aturannya. Satu sumber, dipakai prompts.js. */
export const ATURAN_EARS = [
  'Tiap butir "Kemampuan konkret" WAJIB memakai salah satu dari empat bentuk berikut,',
  'huruf besar pada kata kuncinya, satu perilaku per butir:',
  '',
  ...BENTUK.map((b) => `  ${b.nama}\n    ${b.contoh}`),
  '',
  'Satu butir hanya boleh memuat SATU perilaku. Kalau ada dua, pecah jadi dua butir.',
  'Butir yang tidak memakai salah satu bentuk itu dianggap belum selesai ditulis.'
].join('\n');

/**
 * Bentuk EARS sebuah butir, atau null kalau tidak mengikuti satu pun.
 * @param {string} baris
 */
export function bentukEars(baris) {
  const t = String(baris || '').trim();
  for (const b of BENTUK) if (b.pola.test(t)) return b.id;
  return null;
}

/**
 * Baca bagian Fitur dan kumpulkan butir "Kemampuan konkret" per fitur.
 *
 * Sengaja toleran terhadap variasi penulisan model: penanda boleh ditulis dengan
 * atau tanpa tebal, dengan atau tanpa titik dua, dan butirnya boleh menjorok
 * berapa spasi pun. Yang diperiksa bentuk kalimatnya, bukan kerapian markdown-nya.
 */
export function butirKemampuan(markdown) {
  const baris = String(markdown || '').split(/\r?\n/);
  const keluar = [];

  let fitur = '(tanpa nama)';
  let didalam = false;

  for (const b of baris) {
    const judul = /^#{2,4}\s+(.+?)\s*$/.exec(b);
    if (judul) {
      fitur = judul[1].replace(/\*/g, '').trim();
      didalam = false;
      continue;
    }

    if (/kemampuan\s+konkret/i.test(b)) {
      didalam = true;
      continue;
    }

    // Butir tingkat atas yang lain (Prioritas, Di luar cakupan) menutup bloknya.
    if (didalam && /^\s{0,1}[-*]\s+\*\*/.test(b)) {
      didalam = false;
      continue;
    }

    if (!didalam) continue;
    if (!b.trim()) continue;

    const butir = /^\s*[-*]\s+(.+?)\s*$/.exec(b);
    if (butir) keluar.push({ fitur, teks: butir[1].trim() });
    else if (!/^\s/.test(b)) didalam = false; // paragraf baru di tepi kiri
  }

  return keluar;
}

/**
 * Periksa seluruh butir kemampuan pada bagian Fitur.
 *
 * @returns {{total:number, sesuai:number, pelanggaran:Array<{fitur:string,teks:string}>}}
 */
export function periksaEars(markdown) {
  const butir = butirKemampuan(markdown);
  const pelanggaran = butir.filter((x) => !bentukEars(x.teks));
  return { total: butir.length, sesuai: butir.length - pelanggaran.length, pelanggaran };
}

/**
 * Ringkasan siap tempel untuk prompt tahap Audit.
 *
 * Dihitung KODE, bukan model. Tahap Audit tidak perlu "menyadari" pelanggaran
 * bentuk — ia cukup diberi daftarnya lalu memutuskan seberapa berat. Ini pola
 * yang sama dengan pipeline/lock.js: hal yang bisa dipastikan, dipastikan.
 */
export function laporanEars(markdown) {
  const { total, sesuai, pelanggaran } = periksaEars(markdown);
  if (!total) return '';
  if (!pelanggaran.length) {
    return `PEMERIKSAAN BENTUK REQUIREMENT (otomatis): ${total} butir kemampuan, semuanya sudah berbentuk EARS.`;
  }

  const daftar = pelanggaran
    .slice(0, 12)
    .map((p) => `  - [${p.fitur}] ${p.teks.slice(0, 150)}`)
    .join('\n');
  const sisa = pelanggaran.length > 12 ? `\n  … dan ${pelanggaran.length - 12} butir lain.` : '';

  return [
    `PEMERIKSAAN BENTUK REQUIREMENT (otomatis, sudah dihitung — jangan hitung ulang):`,
    `${sesuai} dari ${total} butir kemampuan sudah berbentuk EARS.`,
    `Butir berikut BELUM, dan tidak bisa diverifikasi apa adanya:`,
    daftar + sisa
  ].join('\n');
}
