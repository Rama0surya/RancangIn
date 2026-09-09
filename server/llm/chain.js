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
 * Pilihan ditaruh di DEPAN, tidak menggantikan rantai: kalau model itu ternyata
 * mati atau hilang dari katalog, pencadangan yang sudah ada tetap menyelamatkan
 * pekerjaan. Timpaan plan mengalahkan setelan global; keduanya mengalahkan .env.
 */
export function resolveChain({ chain, planPref = null, globalPref = null }) {
  const base = (Array.isArray(chain) ? chain : []).filter(Boolean);
  const pick = String(planPref || globalPref || '').trim();
  if (!pick) return [...base];
  return [pick, ...base.filter((m) => m !== pick)];
}
