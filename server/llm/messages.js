// Penyaring pesan gagal ke arah pengguna.
//
// Seluruh pesan kegagalan model lahir di satu tempat — classify() di client.js —
// dan pesan-pesan itu jujur sampai membocorkan hal yang bukan urusan pengguna:
// "Saldo penyedia untuk X habis (402)", "Kuota X sedang penuh (429)", nama model
// yang mati, bahkan alamat gateway internal. Pengguna tidak bisa berbuat apa pun
// dengan keterangan itu, sementara keterangan itu memberi tahu orang luar keadaan
// tagihan dan bentuk infrastruktur di belakang aplikasi.
//
// Jadi ada dua tingkat, dan pemisahannya ditegakkan di sini, bukan di tiap rute:
//   - pengguna  : dua kalimat, tanpa angka status, tanpa nama model, tanpa penyedia.
//   - admin     : pesan asli, lewat log server dan halaman Admin/Setelan.
//
// Kesalahan yang BUKAN kegagalan penyedia (gerbang tahap terkunci, jawaban model
// kosong, permintaan revisi kosong) diteruskan apa adanya. Itu keterangan yang
// bisa ditindaklanjuti pengguna dan tidak membocorkan apa pun.

import { ModelError } from './client.js';

const SIBUK = 'Server sedang sibuk. Coba lagi sebentar lagi.';
const TIDAK_BISA = 'Model sedang tidak bisa dipakai. Hubungi admin.';

// Kode yang berarti "coba lagi nanti, ini akan pulih sendiri".
const SEMENTARA = new Set(['rate_limited', 'insufficient_balance', 'forbidden', 'timeout', 'network', 'empty']);

/**
 * Pesan yang aman ditampilkan ke pengguna mana pun.
 *
 * Dipanggil di setiap batas keluar: SSE tahap, SSE chat, dan sendError().
 */
export function publicMessage(err) {
  if (!(err instanceof ModelError)) return err?.message || 'Terjadi kesalahan. Coba lagi.';

  // Dibatalkan bukan kegagalan — pengguna sendiri yang menekan Hentikan.
  if (err.code === 'aborted') return 'Dihentikan.';

  if (SEMENTARA.has(err.code)) return SIBUK;
  if (err.status >= 500) return SIBUK;

  // 401 (kunci ditolak), 404 (model hilang dari katalog), bad_request, dan sisanya:
  // tidak akan pulih sendiri dalam hitungan menit, jadi jangan menyuruh mencoba lagi.
  return TIDAK_BISA;
}

/** Alasan generik untuk menggantikan lastError di mata non-admin. */
export function publicSkipReason() {
  return 'sedang tidak bisa dipakai';
}
