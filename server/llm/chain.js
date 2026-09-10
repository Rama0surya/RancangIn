// Aturan penyusunan rantai model.
//
// Sengaja dipisah dari router.js: berkas ini tidak menyentuh database, jaringan,
// maupun konfigurasi, sehingga scripts/selftest.mjs bisa mengujinya langsung
// tanpa membuka SQLite. Kesalahan di sini akan menentukan model mana yang
// menghabiskan kredit, jadi ia pantas diuji sendiri.

/**
 * Bentuk baku preferensi model: satu kunci per tier, isinya string atau null.
 *
 * Nilai apa pun yang tidak masuk akal sebagai id model diperlakukan sebagai null
 * (artinya "ikut bawaan"), bukan dilempar sebagai error — supaya isi kolom yang
 * telanjur rusak tidak pernah bisa membuat pemanggilan model gagal.
 */
export function normalizePrefs(raw, tiers) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const tier of tiers) {
    const v = src[tier];
    const s = typeof v === 'string' ? v.trim() : '';
    // Id model tidak pernah mengandung spasi.
    out[tier] = s && s.length <= 120 && !/\s/.test(s) ? s : null;
  }
  return out;
}

/**
 * Gabungkan rantai bawaan dengan satu model pilihan.
 *
 * Timpaan plan mengalahkan setelan global; keduanya mengalahkan .env.
 *
 * Dua perilaku, dipisahkan oleh `strict`:
 *
 *   strict = true  (bawaan sejak versi ini)
 *     Model yang DIPILIH adalah satu-satunya yang dicoba. Kalau ia gagal,
 *     permintaan gagal — bukan diam-diam dikerjakan model lain. Alasannya bukan
 *     teknis melainkan kepercayaan: admin yang memilih sebuah model berhak
 *     mendapat model itu, dan pengalihan otomatis membuat tagihan serta kualitas
 *     keluaran jadi tidak bisa diramalkan.
 *
 *   strict = false
 *     Perilaku lama: pilihan ditaruh di DEPAN rantai tanpa membuang cadangan.
 *     Dinyalakan admin lewat saklar darurat, mis. ketika saldo penyedia utama
 *     belum terisi dan pekerjaan tetap harus jalan.
 *
 * Tier yang TIDAK punya pilihan eksplisit tidak terpengaruh sama sekali: rantai
 * .env keluar apa adanya, karena di situ memang tidak ada niat yang bisa dilanggar.
 */
export function resolveChain({ chain, planPref = null, globalPref = null, strict = false }) {
  const base = (Array.isArray(chain) ? chain : []).filter(Boolean);
  const pick = String(planPref || globalPref || '').trim();
  if (!pick) return [...base];
  if (strict) return [pick];
  return [pick, ...base.filter((m) => m !== pick)];
}
