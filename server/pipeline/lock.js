// Kontrak yang dibaca coding agent di setiap sesi.
//
// Disusun KODE, bukan model. Alasannya terukur: tahap Aturan Agent pernah menulis blok
// perintah yang meyakinkan — `npm run test`, `npm run test:e2e` dengan Playwright,
// `npm run lint` dengan ESLint — padahal tidak satu pun berasal dari keputusan mana pun.
// Playwright dan ESLint nol kemunculan di dokumen Stack maupun PRD; framework unit test
// yang dirujuk `npm run test` bahkan tidak pernah dipilih di berkas mana pun. Model
// mengarang karena diminta "ambil dari keputusan teknis" untuk sesuatu yang tidak ada
// di sana.
//
// Berkas ini hanya menyalin yang memang sudah tertulis. Kalau sumbernya kosong, ia
// menulis "BELUM DIPUTUSKAN" — dan lubang itu terlihat, bukan tertambal karangan.
//
// Berkas ini juga satu-satunya yang wajib dibaca tiap sesi. Sebelumnya prompt pembuka
// menyuruh membaca seluruh docs/ — terukur 123.669 karakter, sekitar 30 ribu token per
// task. Pada jendela 32k itu menghabiskan 94% konteks sebelum satu baris kode dibaca.

import { readDoc, readSection, stripMarkers } from './documents.js';

const KOSONG = '_BELUM DIPUTUSKAN — jalankan ulang tahap yang bersangkutan._';

/** Ambil satu bagian "## Judul" atau "### Judul" dari markdown, tanpa headingnya. */
function ambilBagian(md, judul) {
  const teks = String(md || '');
  const re = new RegExp(`^(#{2,3})\\s+${judul}\\s*$`, 'im');
  const m = re.exec(teks);
  if (!m) return '';

  const level = m[1].length;
  const mulai = m.index + m[0].length;
  // Berhenti di heading berikutnya yang setingkat atau lebih tinggi.
  const sisa = teks.slice(mulai);
  const berikut = new RegExp(`^#{1,${level}}\\s+`, 'm').exec(sisa);
  return (berikut ? sisa.slice(0, berikut.index) : sisa).trim();
}

/** Baris tabel markdown jadi array kolom, tanpa baris pemisah. */
function barisTabel(md) {
  return String(md || '')
    .split('\n')
    .filter((l) => l.trim().startsWith('|') && !/^\s*\|[\s|:-]+\|\s*$/.test(l))
    .map((l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()))
    .filter((cols) => cols.length > 1);
}

/** Daftar `tabel.kolom` dari bagian Skema Data — inilah nama yang tidak boleh berubah. */
function daftarKolom(prd) {
  const skema = readSection(prd, 'schema');
  if (!skema) return '';

  const keluar = [];
  const re = /^###\s+([a-z_][a-z0-9_]*)\s*$/gim;
  let m;
  const posisi = [];
  while ((m = re.exec(skema))) posisi.push({ nama: m[1], at: m.index + m[0].length });

  for (const [i, p] of posisi.entries()) {
    const blok = skema.slice(p.at, posisi[i + 1]?.at ?? skema.length);
    const baris = barisTabel(blok);

    // Bagian "### Relasi", "### Diagram", dan "### Aturan Akses" juga berupa heading
    // tingkat tiga dan sebagiannya juga berisi tabel. Yang membedakan tabel definisi
    // kolom adalah baris kepalanya: prompt tahap Skema Data mewajibkan kolom pertama
    // bernama "Kolom". Tanpa penyaring ini, "Diagram" ikut terdaftar sebagai tabel.
    if (!baris.length || baris[0][0].toLowerCase() !== 'kolom') continue;

    const kolom = baris
      .slice(1)
      .map((c) => c[0].replace(/`/g, '').trim())
      .filter((c) => /^[a-z_][a-z0-9_]*$/i.test(c));
    if (kolom.length) keluar.push(`- \`${p.nama}\`: ${kolom.map((k) => `\`${k}\``).join(', ')}`);
  }
  return keluar.join('\n');
}

/** Satu baris per endpoint: METHOD /path — diambil dari tabel Endpoint di Kontrak Teknis. */
function daftarEndpoint(prd) {
  const kontrak = readSection(prd, 'contract');
  if (!kontrak) return '';

  const blok = ambilBagian(kontrak, 'Endpoint') || kontrak;
  const keluar = [];
  for (const cols of barisTabel(blok)) {
    const method = cols[0].replace(/`/g, '').trim().toUpperCase();
    const path = cols[1]?.replace(/`/g, '').trim();
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method) || !path) continue;
    const baris = `- \`${method} ${path}\``;
    if (!keluar.includes(baris)) keluar.push(baris);
  }
  return keluar.join('\n');
}

const atau = (isi, cadangan = KOSONG) => (String(isi || '').trim() ? String(isi).trim() : cadangan);

/**
 * Susun docs/07-lock.md dari dokumen yang sudah ada.
 *
 * Dipanggil di tahap terakhir, dan ditulis ulang setiap kali tahap itu dijalankan.
 */
export function buildLock(planId, planName) {
  const stack = readDoc(planId, 'docs/01-stack.md');
  const prd = readDoc(planId, 'docs/02-prd.md');
  const flows = readSection(prd, 'flows');

  const terkunci = ambilBagian(stack, 'Keputusan Terkunci');

  return `# Kontrak Proyek — ${planName}

Berkas ini disusun otomatis dari dokumen perencanaan. **Jangan disunting tangan** — ia
ditulis ulang setiap kali tahap terakhir dijalankan. Kalau ada yang salah di sini,
perbaiki dokumen sumbernya lalu jalankan ulang tahapnya.

Ini satu-satunya berkas yang perlu dibaca di setiap sesi. Sisanya dibaca hanya ketika
sebuah task menyebutnya.

## Perintah

${atau(ambilBagian(terkunci, 'Perintah'))}

## Paket dan scaffold

${atau(ambilBagian(terkunci, 'Paket dan scaffold'))}

## Versi

${atau(ambilBagian(stack, 'Versi'))}

## Variabel lingkungan

${atau(ambilBagian(terkunci, 'Variabel lingkungan'))}

## Basis data dan migrasi

${atau(ambilBagian(terkunci, 'Basis data dan migrasi'))}

## Strategi test

${atau(ambilBagian(terkunci, 'Strategi test'))}

## Struktur folder

${atau(ambilBagian(flows, 'Struktur Folder'))}

## Nama tabel dan kolom — FINAL

Dikutip apa adanya dari Skema Data. Jangan ganti nama, jangan tambah, jangan hapus.

${atau(daftarKolom(prd))}

## Endpoint — FINAL

${atau(daftarEndpoint(prd))}

## Larangan

- Jangan mengubah nama tabel, nama kolom, atau bentuk endpoint di atas.
- Jangan menambah pustaka di luar yang tercantum di bagian Versi.
- Jangan menambah fitur yang tidak ada di \`docs/02-prd.md\`.
- Jangan mengubah desain diam-diam saat menemui kesulitan — berhenti dan jelaskan.
- Kerjakan hanya task yang diminta. Jangan menyentuh task lain.

## Kalau ada yang belum diputuskan

Bagian mana pun di atas yang bertuliskan BELUM DIPUTUSKAN berarti keputusannya memang
belum pernah diambil. **Jangan menebak.** Berhenti, sebutkan bagian mana, dan tanyakan.
`;
}
