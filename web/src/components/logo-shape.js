// Geometri lambang Rancang — SATU-SATUNYA sumber kebenarannya.
//
// Diimpor dua arah: komponen React <Logo> memakainya untuk merender di layar,
// dan scripts/make-icons.mjs memakainya untuk membangkitkan web/public/favicon.svg
// beserta PNG untuk iOS dan Android. Jadi bentuknya tidak bisa melenceng antara
// yang tampil di aplikasi dan yang tampil di bilah tab.
//
// Berkas ini sengaja JavaScript polos tanpa JSX supaya Node bisa mengimpornya
// langsung tanpa alat bantu apa pun (web/package.json bertipe module).
//
// ---------------------------------------------------------------------------
// Kenapa bentuknya begini
//
// Metafora inti aplikasi ini adalah tangga: sepuluh tahap yang dinaiki satu per
// satu dan dikunci sebelum lanjut. Kelas .ladder dan komponen Ladder di
// StagesView sudah memakai bahasa itu, jadi lambangnya ikut — bukan inisial.
//
// Tiga angka di bawah ditentukan oleh keterbacaan di 16px, bukan oleh selera:
//
//   tinggi balok 5.2 dan celah 2.6  -> di 16px jadi 3,5px dan 1,7px. Celah yang
//                                      lebih tipis dari 1,5px menyatu jadi satu
//                                      gumpalan dan tangganya hilang.
//   rentang 1.6..22.4 dari 24       -> mark mengisi 87% tinggi kanvas. Versi
//                                      pertama hanya 70% dan terlihat kecil
//                                      serta melayang di dalam kotak tab.
//   opasitas 0.45 dan 0.72          -> versi pertama memakai 0.32; balok
//                                      terbawah praktis lenyap di latar gelap.
// ---------------------------------------------------------------------------

/** Ukuran satu balok. Sama untuk ketiganya. */
export const BAR = { w: 9.6, h: 5.2, rx: 1.5 };

/** Kanvas persegi. Semua koordinat di bawah relatif terhadap ini. */
export const VIEWBOX = 24;

/**
 * Tiga balok, dari yang paling bawah ke paling atas.
 * `accent: true` berarti balok itu memakai warna aksen merek — tahap yang sedang
 * dikerjakan. Dua di bawahnya memudar: tahap yang sudah lewat dan terkunci.
 */
export const STEPS = [
  { x: 2, y: 17.2, opacity: 0.45, accent: false },
  { x: 7.2, y: 9.4, opacity: 0.72, accent: false },
  { x: 12.4, y: 1.6, opacity: 1, accent: true }
];

/**
 * Rangkai ketiga balok jadi potongan markup <rect>.
 * Dipakai pembangkit ikon; komponen React merender daftarnya sendiri.
 */
export function stepRects({ step, accent }) {
  return STEPS.map(
    (s) =>
      `<rect x="${s.x}" y="${s.y}" width="${BAR.w}" height="${BAR.h}" rx="${BAR.rx}" ` +
      `fill="${s.accent ? accent : step}"${s.accent ? '' : ` opacity="${s.opacity}"`}/>`
  ).join('');
}
