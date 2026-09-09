// Menyimpulkan asal permintaan saat ada reverse proxy di depan.
//
// Dipisah jadi fungsi murni tanpa impor apa pun supaya scripts/selftest.mjs bisa
// mengujinya tanpa memuat konfigurasi, membuka basis data, atau menyentuh jaringan.
//
// ---------------------------------------------------------------------------
// Kenapa ini penting, dan kenapa versi sebelumnya salah
//
// Versi sebelumnya mengambil potongan PERTAMA dari X-Forwarded-For:
//
//     return fwd.split(',')[0].trim();
//
// Padahal deploy/nginx.conf memakai $proxy_add_x_forwarded_for, yang MENAMBAHKAN
// alamat asli di BELAKANG nilai yang dikirim klien. Jadi siapa pun cukup mengirim
//
//     X-Forwarded-For: 1.2.3.4
//
// dan server memakai "1.2.3.4" sebagai kunci pembatas laju. Diacak tiap
// permintaan, dan penjaga brute-force di rute masuk hilang sepenuhnya.
//
// Header ini hanya boleh dipercaya kalau memang ADA proxy tepercaya di depan,
// dan yang boleh dipercaya cuma potongan yang ditambahkan proxy itu sendiri.
// Karena itu TRUST_PROXY berupa ANGKA: berapa lapis proxy tepercaya, bukan
// sekadar ya/tidak. Nol berarti header diabaikan sama sekali.
// ---------------------------------------------------------------------------

/**
 * @param {object} o
 * @param {string} [o.forwardedFor]  isi header X-Forwarded-For apa adanya
 * @param {string} [o.socketAddress] alamat sambungan TCP yang sebenarnya
 * @param {number} [o.trustProxy]    jumlah lapis proxy tepercaya (0 = tidak ada)
 * @returns {string}
 */
export function pickClientIp({ forwardedFor = '', socketAddress = '', trustProxy = 0 } = {}) {
  const direct = String(socketAddress || '').trim() || 'unknown';

  const hops = Number(trustProxy);
  if (!Number.isFinite(hops) || hops < 1) return direct;

  const chain = String(forwardedFor || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!chain.length) return direct;

  // Satu lapis proxy: yang tepercaya adalah entri TERAKHIR, karena itulah yang
  // ditambahkan proxy tersebut. Dua lapis: mundur satu lagi. Entri sebelum itu
  // seluruhnya berasal dari klien dan tidak boleh dipercaya.
  const index = chain.length - hops;
  return chain[index > 0 ? index : 0];
}

/**
 * Apakah permintaan sampai lewat HTTPS.
 * X-Forwarded-Proto ikut dibaca hanya kalau ada proxy tepercaya — dengan alasan
 * yang sama: tanpa proxy, header itu sepenuhnya dikarang klien.
 */
export function pickSecure({ encrypted = false, forwardedProto = '', trustProxy = 0 } = {}) {
  if (encrypted) return true;
  const hops = Number(trustProxy);
  if (!Number.isFinite(hops) || hops < 1) return false;
  return String(forwardedProto || '')
    .split(',')[0]
    .trim()
    .toLowerCase() === 'https';
}
