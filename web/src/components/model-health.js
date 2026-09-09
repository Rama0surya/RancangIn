// Menerjemahkan rekam jejak satu model jadi warna titik dan satu kalimat pendek.
//
// Dipisah dari ModelPicker.jsx supaya scripts/selftest.mjs bisa mengujinya — dan
// itu bukan formalitas: versi pertama fungsi ini menulis "terpakai 1x tanpa
// masalah" untuk model yang rekam jejaknya 1 berhasil : 2 gagal, dan label itu
// ikut membuat orang memilih model yang kemudian hampir selalu dialihkan ke
// cadangan. Label yang salah di sini menghabiskan waktu dan kredit orang.

// Di atas angka ini, model dianggap tidak bisa diandalkan meski kadang berhasil.
// Satu kegagalan dari lima berarti pekerjaan sering dialihkan — dan pengalihan
// itulah yang membuat orang mengira pilihannya diabaikan.
export const AMBANG_GAGAL = 20;

/**
 * @param {object|undefined} entry satu baris dari GET /api/models
 * @returns {{tone: string, label: string}} tone dipetakan ke warna di ui.jsx
 */
export function modelState(entry) {
  if (!entry) return { tone: 'todo', label: 'belum diketahui' };

  // Hilang dari katalog: memilihnya berarti pasti dilewati.
  if (entry.inCatalog === false) return { tone: 'missing', label: 'tidak ada di katalog' };

  // Sedang didinginkan setelah gagal — keadaan sekarang, bukan rekam jejak.
  if (entry.cooling) return { tone: 'cooling', label: `sedang dingin ~${entry.coolingSeconds}s` };

  const oks = entry.oks || 0;
  const fails = entry.fails || 0;
  const total = oks + fails;

  // Gateway mendaftarkan semua model apa adanya, termasuk yang kreditnya habis.
  // Menandai semua yang terdaftar sebagai "siap" berarti menjanjikan hal yang
  // belum terbukti sampai model itu benar-benar dipanggil sekali.
  if (!total) return { tone: 'todo', label: 'terdaftar, belum pernah dipakai' };

  if (!oks) return { tone: 'missing', label: `${fails}x dicoba, semuanya gagal` };

  const persen = Math.round((fails / total) * 100);
  if (!fails) return { tone: 'ready', label: `berhasil ${oks}x, belum pernah gagal` };
  if (persen >= AMBANG_GAGAL) {
    return { tone: 'cooling', label: `sering dialihkan — berhasil ${oks}x, gagal ${fails}x (${persen}%)` };
  }
  return { tone: 'ready', label: `berhasil ${oks}x, gagal ${fails}x` };
}
