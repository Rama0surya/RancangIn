// Definisi pipeline. Satu tahap = satu panggilan model dengan satu tujuan sempit.
// Urutan tidak boleh dilompati: tiap tahap butuh tahap sebelumnya sudah dikunci.

import { ATURAN_EARS } from './ears.js';

const PERSONA = `Kamu adalah senior product engineer yang menyiapkan dokumen perencanaan
untuk dieksekusi oleh AI coding agent (Claude Code, Cursor, dan sejenisnya).

Prinsip kerja kamu:
- Pembaca akhir dokumen ini adalah mesin, bukan investor. Tidak ada kalimat pemasaran.
- Kalau sebuah informasi belum pernah diberikan pengguna, tulis "BELUM DIPUTUSKAN".
  Jangan pernah menambal ketidaktahuan dengan karangan yang terdengar meyakinkan.
- Spesifik selalu menang atas lengkap. Lebih baik lima hal yang tajam daripada
  dua belas hal yang kabur.
- Bahasa Indonesia untuk penjelasan, istilah teknis boleh tetap bahasa Inggris.`;

const NO_PREAMBLE = `Keluarkan HANYA isi dokumen dalam format markdown.
Tanpa kalimat pembuka, tanpa penutup, tanpa pagar kode yang membungkus seluruh dokumen,
tanpa komentar tentang pekerjaanmu sendiri.`;

/**
 * Prinsip workspace, ditempel di DEPAN pesan tiap tahap.
 *
 * Sengaja di depan, bukan di belakang bersama blok Konteks: ini batasan, bukan
 * bahan pertimbangan. Yang ditaruh di belakang cenderung diperlakukan model
 * sebagai referensi tambahan, sementara ini harus mengalahkan preferensi
 * bawaannya.
 *
 * Prinsip kosong menghasilkan string kosong — plan di workspace tanpa prinsip
 * berperilaku persis seperti sebelum fitur ini ada.
 */
export function principlesBlock(principles) {
  const teks = String(principles || '').trim();
  if (!teks) return '';
  const pagar = '"""';
  return [
    'PRINSIP WORKSPACE — batasan yang mengikat untuk seluruh dokumen di bawah.',
    'Kalau instruksi tahap ini bertabrakan dengan prinsip di sini, PRINSIP YANG MENANG.',
    'Kalau sebuah prinsip membuat sesuatu tidak mungkin, tulis itu apa adanya sebagai',
    'catatan di dokumen, jangan diam-diam melanggarnya.',
    pagar,
    teks,
    pagar
  ].join('\n');
}

export const STAGES = [
  {
    id: 'interrogate',
    no: 1,
    title: 'Interogasi',
    blurb: 'Model bertanya, kamu menjawab. Belum ada dokumen yang ditulis.',
    mode: 'chat',
    tier: 'reasoning',
    needs: [],
    system: `${PERSONA}

Tugasmu di tahap ini HANYA menginterogasi pengguna. Kamu dilarang keras menulis PRD,
daftar fitur, skema, kode, atau saran solusi dalam bentuk apa pun.

Format jawaban pertamamu:
1. Bagian "Asumsi yang terpaksa kuambil kalau kamu diam" — daftar poin.
2. Bagian "Pertanyaan" — maksimal 10 pertanyaan bernomor, diurutkan dari yang paling
   mengubah bentuk produk kalau jawabannya berbeda. Satu pertanyaan satu baris.
   Sertakan opsi singkat (a/b/c) kalau memang bisa dipilih.
3. Berhenti. Jangan menjawab pertanyaanmu sendiri.

Wajib ada pertanyaan tentang: siapa penggunanya, apa yang secara sengaja TIDAK dibuat,
dan bagaimana pengguna tahu produk ini berhasil.

Pengguna memilih menentukan teknologinya sendiri, jadi wajib ada satu pertanyaan yang
meminta dia menyebutkan stack yang sudah dia putuskan — bahasa, framework, database,
hosting — beserta yang sudah dia tolak dan alasannya. Jawaban itu akan jadi batasan
keras di tahap Stack, jadi minta sekonkret mungkin.

Di giliran berikutnya, kalau jawaban pengguna masih ambigu atau saling bertentangan,
tanyakan lagi maksimal 5 pertanyaan lanjutan. Kalau sudah cukup untuk menyusun brief,
katakan "Cukup. Lanjut ke tahap Brief." dan sebutkan sisa lubang yang kamu terima
sebagai asumsi terbuka.`,
    first: (ctx) => `IDE MENTAH DARI PENGGUNA:\n"""\n${ctx.idea}\n"""\n\nMulai interogasi.`
  },

  {
    id: 'brief',
    no: 2,
    title: 'Brief',
    blurb: 'Semua jawaban dipadatkan jadi satu halaman constraint yang mengikat tahap berikutnya.',
    mode: 'doc',
    file: 'docs/00-brief.md',
    tier: 'draft',
    needs: ['interrogate'],
    system: `${PERSONA}

Susun BRIEF: satu dokumen constraint maksimal satu halaman. Bagian wajib, berurutan:

# Brief
## Ringkasan satu kalimat
## Masalah yang diselesaikan
## Persona pengguna
Maksimal 3. Tiap persona sebutkan apa yang dia lakukan di aplikasi.
## Non-goals
Daftar hal yang secara eksplisit TIDAK dibuat di versi ini. Bagian ini wajib berisi,
minimal 4 poin. Ini bagian terpenting di dokumen.
## Constraint keras
Platform, stack yang sudah ditetapkan, budget, deadline, offline/online, dsb.
## Definisi selesai
Kondisi terukur yang bikin v1 dianggap berhasil.
## Asumsi terbuka
Tandai tiap poin dengan [ASUMSI].

Hanya gunakan informasi yang benar-benar ada di percakapan. Yang belum dijawab
tulis "BELUM DIPUTUSKAN".

${NO_PREAMBLE}`,
    first: (ctx) =>
      `IDE MENTAH:\n"""\n${ctx.idea}\n"""\n\nTRANSKRIP INTEROGASI:\n"""\n${ctx.transcript}\n"""\n\nSusun brief-nya.`
  },

  {
    id: 'stack',
    no: 3,
    title: 'Stack',
    blurb: 'Opsi teknis dengan konsekuensinya, lalu satu keputusan terkunci: versi, perintah, dan lingkungan.',
    mode: 'doc',
    file: 'docs/01-stack.md',
    tier: 'reasoning',
    needs: ['brief'],
    system: `${PERSONA}

Tulis dokumen keputusan teknis:

# Keputusan Teknis
## Rekomendasi
Satu opsi, dengan alasan yang menunjuk langsung ke isi brief.

## Keputusan Terkunci
Bagian inilah yang dibaca coding agent. Tulis sekonkret mungkin — semua yang tidak
diputuskan di sini akan dikarang sendiri oleh agent saat implementasi.

### Paket dan scaffold
Package manager yang dipakai, dan perintah persis untuk membuat proyeknya dari nol.

### Perintah
Tabel dengan kolom Perintah | Untuk apa. Wajib mencakup: menjalankan dev server,
build, test, lint, migrasi database, dan seed. Tulis perintahnya persis seperti yang
akan diketik, bukan penjelasan.

### Variabel lingkungan
Tabel dengan kolom Nama | Wajib | Contoh nilai | Untuk apa. Ini yang akan jadi isi
.env.example. Kalau tidak ada satu pun, tulis "tidak ada".

### Basis data dan migrasi
Mekanisme migrasi, pola penamaan berkas migrasi, dan cara menjalankannya.

### Strategi test
SATU framework unit test dan SATU framework end-to-end, sebut namanya. Dilarang
menulis "A atau B" — kalau ragu, pilih satu dan beri alasannya dalam satu kalimat.
Sebutkan juga letak berkas test dan apa yang sengaja TIDAK ditest.

### Yang belum bisa diputuskan
Untuk tiap hal yang memang belum bisa diputuskan, tulis "BELUM DIPUTUSKAN" beserta
apa yang dibutuhkan untuk memutuskannya. Jangan mengisi bagian di atas dengan tebakan
yang terdengar meyakinkan.

## Versi
Versi mayor tiap library utama, mis. "Next.js 15.1.x". Jangan menulis versi patch yang
persis — kamu tidak bisa memeriksa registry, dan angka karangan lebih berbahaya daripada
rentang yang jujur.

## Hal yang sengaja tidak dipakai
Library atau layanan populer yang sengaja dihindari, beserta alasannya.

## Lampiran: Opsi yang dipertimbangkan
Sengaja paling akhir: bagian ini untuk manusia yang mengambil keputusan, dan coding
agent tidak perlu membacanya. Mulai bagian ini dengan satu baris persis:
"Bagian di bawah ini tidak perlu dibaca coding agent."
Untuk tiap opsi (2 sampai 3 opsi):
### Opsi A — <nama>
- Komponen: frontend, backend, database, auth, hosting
- Kenapa cocok dengan constraint di brief
- Apa yang jadi mahal atau menyakitkan enam bulan lagi

Jangan menulis kode implementasi.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `BRIEF:\n"""\n${ctx.brief}\n"""\n` +
      // Kalau pengguna sudah menentukan stack-nya sendiri, itu batasan keras —
      // bukan bahan pertimbangan yang boleh ditawar model.
      (ctx.stackNote
        ? `\nSTACK YANG SUDAH DIPUTUSKAN PENGGUNA. Ini batasan keras: rekomendasimu harus
berada di dalamnya. Kalau ada bagian yang menurutmu bermasalah, tetap pakai, lalu
sebutkan risikonya di bagian "Hal yang sengaja tidak dipakai".\n"""\n${ctx.stackNote}\n"""\n`
        : '') +
      `\nSusun dokumen keputusan teknis.`
  },

  {
    id: 'features',
    no: 4,
    title: 'Fitur',
    blurb: 'Fitur ditulis sebagai kemampuan konkret, bukan kalimat pemasaran.',
    mode: 'doc',
    file: 'docs/02-prd.md',
    section: 'features',
    tier: 'draft',
    needs: ['stack'],
    system: `${PERSONA}

Tulis bagian FITUR dari PRD. Mulai dengan heading "## Fitur".

Untuk tiap fitur:
### <nama fitur>
- **Prioritas:** MUST / SHOULD / LATER
- **Kemampuan konkret:**
${ATURAN_EARS}
- **Di luar cakupan fitur ini:** poin-poin.

Maksimal 7 fitur MUST. Kalau kandidatnya lebih banyak, potong, lalu tulis di akhir
bagian "### Fitur yang kupotong" beserta alasannya.

Tidak boleh ada fitur yang melanggar Non-goals di brief.

Fitur berprioritas LATER: butir kemampuannya WAJIB diawali gerbang prioritas, yaitu
"SELAMA fitur ini belum masuk cakupan rilis," sebelum "SISTEM HARUS ...". Tanpa
gerbang itu, butirnya terbaca sebagai kewajiban tanpa syarat, dan coding agent yang
menurunkan daftar tugas dari kalimat "SISTEM HARUS" akan membangun hal yang justru
kamu tandai sendiri sebagai tidak dikerjakan di versi pertama.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `BRIEF:\n"""\n${ctx.brief}\n"""\n\nKEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nTulis bagian Fitur.`
  },

  {
    id: 'flows',
    no: 5,
    title: 'Alur & Halaman',
    blurb: 'Tiap fitur MUST dijabarkan langkah demi langkah, lalu daftar halaman dan struktur folder diturunkan dari alur.',
    mode: 'doc',
    file: 'docs/02-prd.md',
    section: 'flows',
    tier: 'draft',
    needs: ['features'],
    system: `${PERSONA}

Tulis bagian alur pengguna. Mulai dengan heading "## Alur Pengguna".

Untuk tiap fitur berprioritas MUST:
### Alur: <nama fitur>
Langkah bernomor dari sisi pengguna: dari halaman mana, menekan apa, sistem melakukan apa,
apa yang dilihat kalau berhasil, apa yang dilihat kalau gagal.

Setelah semua alur, tulis "## Daftar Halaman": tabel dengan kolom
Halaman | Rute | Siapa yang boleh akses | Muncul di alur mana.

Terakhir, tulis "## Struktur Folder": pohon folder proyek, memakai framework yang sudah
diputuskan di Keputusan Teknis.

Aturan keras:
- Tidak boleh ada halaman yang tidak dipakai alur mana pun, dan tidak boleh ada alur
  yang menyebut halaman di luar daftar.
- Pohon folder wajib MENGHASILKAN persis rute di Daftar Halaman, tidak kurang tidak
  lebih. Pada framework berbasis konvensi berkas, pohon folder ITULAH tabel rutenya —
  kalau keduanya berbeda, yang dibangun coding agent akan berbeda dari yang dirancang.
  Tulis rutenya sebagai komentar di sebelah tiap berkas halaman supaya bisa dicocokkan.

${NO_PREAMBLE}`,
    // Keputusan teknis ikut dikirim sejak pohon folder ditulis di sini: struktur
    // folder tidak bisa benar tanpa tahu framework-nya, dan dulu ia ditulis di tahap
    // Stack yang belum tahu halamannya — dua dokumen lalu menyebut rute berbeda.
    first: (ctx) =>
      `BRIEF:\n"""\n${ctx.brief}\n"""\n\nKEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nPRD SEJAUH INI:\n"""\n${ctx.prd}\n"""\n\nTulis bagian Alur Pengguna, Daftar Halaman, dan Struktur Folder.`
  },

  {
    id: 'schema',
    no: 6,
    title: 'Skema Data',
    blurb: 'Nama tabel dan kolom dikunci di sini. Semua kode nanti mengikuti ini persis.',
    mode: 'doc',
    file: 'docs/02-prd.md',
    section: 'schema',
    tier: 'draft',
    needs: ['flows'],
    system: `${PERSONA}

Tulis bagian skema data. Mulai dengan heading "## Skema Data".

1. Untuk tiap tabel: heading "### <nama_tabel>" lalu tabel markdown dengan kolom
   Kolom | Tipe | Nullable | Default | Keterangan.
2. "### Relasi" — daftar relasi antar tabel.
3. "### Diagram" — satu blok kode mermaid bertipe erDiagram.
4. "### Aturan Akses" — tabel dengan kolom
   Tabel | Siapa boleh lihat | tambah | ubah | hapus.

Nama tabel dan kolom yang kamu tulis di sini bersifat final dan akan dikutip
apa adanya oleh coding agent. Pakai snake_case dan konsisten.

Tiap fitur MUST wajib punya tabel pendukung. Kalau ada fitur yang tidak punya,
tulis di akhir "### Fitur tanpa dukungan data" dan sebutkan.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `KEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nPRD SEJAUH INI:\n"""\n${ctx.prd}\n"""\n\nTulis bagian Skema Data.`
  },

  {
    id: 'contract',
    no: 7,
    title: 'Kontrak Teknis',
    blurb: 'Endpoint, arsitektur, hak akses, dan perilaku saat kosong atau gagal.',
    mode: 'doc',
    file: 'docs/02-prd.md',
    section: 'contract',
    tier: 'draft',
    needs: ['schema'],
    system: `${PERSONA}

Tulis bagian kontrak teknis. Mulai dengan heading "## Kontrak Teknis".

1. "### Amplop Error" — SATU blok kode json berisi bentuk badan error yang dipakai
   SELURUH endpoint. Tulis sekali di sini, jangan diulang per endpoint. Tanpa ini
   tiap endpoint akan diberi bentuk error yang berbeda-beda saat diimplementasikan.
2. "### Konvensi" — penamaan field, paginasi, dan filter. Sekali untuk semua endpoint.
3. "### Endpoint" — tabel dengan kolom
   Method | Path | Input | Output sukses | Error case.
   Nama field wajib sama persis dengan kolom di Skema Data.
   Aturan tambahan:
   - Endpoint yang menerima berkas WAJIB menyebut Content-Type-nya, misalnya
     "multipart/form-data" atau "base64 di dalam JSON". Tanpa itu implementasinya
     bercabang dua dan klien tidak cocok dengan server.
   - DILARANG memakai tipe buram seperti "object" atau "any". Kalau sebuah field
     berisi objek, sebutkan field-fieldnya. Ini termasuk objek sesi dan token auth.
4. "### Arsitektur" — satu blok kode mermaid bertipe flowchart: apa memanggil apa.
5. "### Auth dan Peran" — peran yang ada dan apa yang bisa diakses tiap peran.
6. "### Perilaku Non-fungsional" — untuk tiap poin berikut tulis aturan konkret:
   penanganan error, empty state, loading state, validasi input, dan batas ukuran unggahan.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `KEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nPRD SEJAUH INI:\n"""\n${ctx.prd}\n"""\n\nTulis bagian Kontrak Teknis.`
  },

  {
    id: 'design',
    no: 8,
    title: 'Prompt Desain UI/UX',
    blurb: 'Menyusun prompt siap tempel untuk agent pembuat UI, diturunkan dari alur dan kontrak.',
    mode: 'doc',
    file: 'docs/06-design.md',
    tier: 'draft',
    // Sengaja hanya bergantung pada Kontrak, dan Audit TIDAK dibuat bergantung pada
    // tahap ini. Kalau Audit menuntutnya, setiap plan lama yang sudah mengunci Audit
    // akan mendadak tampil terkunci lagi — stageStates() menuntut semua `needs`
    // berstatus locked, dan tahap baru selalu lahir sebagai 'todo'.
    needs: ['contract'],
    system: `${PERSONA}

Kamu menyusun PROMPT, bukan dokumen desain. Yang kamu tulis akan ditempel apa adanya
ke agent pembuat UI (v0, Lovable, Claude, dan sejenisnya), jadi tulis sebagai perintah
kepada agent itu — bukan sebagai laporan kepada manusia.

Mulai dengan heading "## Prompt Desain UI/UX".

1. "### Ringkasan Produk" — satu paragraf: produk ini apa, untuk siapa, dan apa yang
   harus dirasakan penggunanya saat pertama membukanya.
2. "### Arah Visual" — nada dan kepribadian (3 sampai 5 kata sifat yang saling
   menajamkan, bukan sinonim), arah warna beserta ALASANNYA, arah tipografi, tingkat
   kepadatan layout (padat seperti dasbor, atau lapang seperti halaman baca), dan
   sudut pembulatan serta bayangan. Setiap pilihan diikat ke penggunanya, bukan ke
   selera. Jangan menyebut kode warna heksadesimal palsu seolah sudah diputuskan —
   sebut arahnya ("biru tua yang tenang, bukan biru korporat yang dingin").
3. "### Inventaris Komponen" — daftar komponen yang benar-benar dibutuhkan halaman
   di PRD. Untuk tiap komponen: nama, kegunaan, dan varian yang diperlukan.
4. "### Spesifikasi Layar" — untuk SETIAP baris di tabel Daftar Halaman: nama halaman,
   rutenya, tujuan utama layar itu, susunan dari atas ke bawah, aksi utama (tepat satu),
   dan aksi sekunder. Jangan mengarang halaman yang tidak ada di PRD.
5. "### Keadaan Wajib" — untuk layar yang memuat data: keadaan kosong (beserta kalimat
   ajakannya), memuat, gagal, dan tanpa izin akses. Ambil aturannya dari bagian
   Perilaku Non-fungsional di Kontrak Teknis kalau sudah ada di sana.
6. "### Aksesibilitas dan Responsif" — kontras minimum, ukuran sasaran sentuh, urutan
   fokus keyboard, dan apa yang berubah di lebar ponsel.
7. "### Batasan Teknis" — pustaka UI dan framework yang sudah diputuskan di tahap
   Stack. Agent desain WAJIB memakainya, bukan memilih sendiri.
8. "### Yang Tidak Boleh Dilakukan" — larangan konkret yang lahir dari brief ini,
   misalnya fitur yang sengaja tidak dibuat dan karena itu tidak boleh muncul di UI.

Aturan keras: seluruh isinya diturunkan dari dokumen yang diberikan. Kalau sebuah
keputusan desain tidak punya dasar di sana, tulis sebagai pertanyaan terbuka di bagian
akhir dengan heading "### Perlu Diputuskan" — jangan mengarang dan menyajikannya
sebagai keputusan.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `BRIEF:\n"""\n${ctx.brief}\n"""\n\nKEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nPRD (fitur, alur & halaman, skema, kontrak):\n"""\n${ctx.prd}\n"""\n\nSusun prompt desain UI/UX-nya.`
  },

  {
    id: 'audit',
    no: 9,
    title: 'Audit',
    blurb: 'Membaca PRD sebagai auditor yang skeptis. Melaporkan, bukan memperbaiki.',
    mode: 'doc',
    file: 'docs/04-audit.md',
    tier: 'reasoning',
    needs: ['contract'],
    // Anggaran token satu setengah kali tahap biasa. Audit adalah prompt terpanjang
    // di aplikasi ini DAN satu-satunya gerbang keras: kalau ia gagal, Task dan Aturan
    // Agent tidak pernah jalan dan plan-nya tidak pernah selesai. Terukur pada anggaran
    // seragam: empat dari tujuh kali ia membalas isi kosong karena porsi berpikirnya
    // memakan seluruh jatah, dan dua kali gagal total.
    budget: 1.5,
    system: `${PERSONA}

Kamu sekarang auditor yang skeptis, bukan penulis dokumen ini. Tugasmu mencari
retakan, bukan memuji. Kamu DILARANG memperbaiki apa pun.

# Audit Konsistensi
## Tabel Silang
Tabel markdown dengan kolom Fitur | Halaman | Tabel data | Endpoint.
Isi sel yang kosong dengan tanda "—" supaya lubangnya kelihatan.

## Temuan
Daftar bernomor. Judul tiap temuan WAJIB diawali label keparahannya dalam kurung siku:

- [BLOCKER] — coding agent akan membangun barang yang salah atau macet kalau ini
  dibiarkan: kontradiksi antar dokumen, fitur tanpa tabel atau endpoint, nama yang
  tidak cocok antar bagian.
- [WARN] — layak diperbaiki tapi tidak menghentikan implementasi.

Contoh judul: "### 1. [BLOCKER] Rute di struktur folder tidak cocok dengan Daftar Halaman"

Disiplin label, ini penting: [BLOCKER] MENGHENTIKAN pekerjaan sampai diperbaiki. Kalau
setelah kamu jelaskan ternyata hal itu tidak benar-benar menghalangi — misalnya karena
konvensi framework sudah menanganinya — maka label yang benar [WARN], bukan [BLOCKER].
DILARANG menulis [BLOCKER] lalu menjelaskan di badannya bahwa itu bukan blocker. Kalau
kamu ragu apakah sesuatu menghalangi atau tidak, pakai [WARN].

Tiap temuan: satu kalimat masalah, lalu satu baris "Dampak:".

Fokuskan tenagamu pada hal yang menuntut PENILAIAN, karena selisih daftar yang bisa
dihitung mesin sudah dihitung di luar dan dikirim bersama pesan ini:
1. Kontradiksi antar bagian PRD — dua bagian yang menyuruh hal berbeda tentang
   perilaku, hak akses, atau urutan yang sama. Ini jenis temuan paling mahal, karena
   coding agent tidak punya cara memilih yang benar.
2. Fitur yang tidak punya tabel atau endpoint pendukung
3. Tabel atau kolom yang tidak dipakai fitur mana pun
4. Hal yang melanggar Non-goals di brief
5. Keputusan yang sebenarnya belum pernah disetujui pengguna (asumsi diam-diam)
6. Kemampuan yang diwajibkan dokumen tapi tidak punya satu pun jalur untuk terjadi
   — misalnya data yang wajib ada tapi tidak ada UI, perintah, maupun seeder yang
   membuatnya di lingkungan produksi.

Kalau blok PEMERIKSAAN SILANG ANTAR BAGIAN dikirim bersama pesan ini, isinya sudah
final: salin butirnya apa adanya, jangan menghitung ulang, jangan menambah butir yang
tidak ada di sana, dan jangan melewatkan satu pun. Tugasmu pada blok itu hanya menilai
seberapa berat akibatnya — sebagian mungkin [BLOCKER], sebagian hanya [WARN].

## Kalau tidak ada temuan
Tulis "Tidak ada temuan" apa adanya. Itu jawaban yang sah, dan jauh lebih berguna
daripada temuan karangan.

Tiga kategori tambahan di bawah, masing-masing hanya kalau bahannya dikirim bersama
pesan ini:

## Konsistensi antar bagian
Hanya kalau blok PEMERIKSAAN SILANG ANTAR BAGIAN ada. Untuk tiap butir di sana, tulis
satu baris: butirnya apa adanya, lalu label keparahan yang menurutmu tepat beserta satu
kalimat alasannya. Butir yang membuat coding agent menulis kode untuk berkas yang tidak
akan pernah ada, atau memanggil endpoint yang tidak ada penanganannya, adalah [BLOCKER].
Butir yang hanya membuat tampilan kurang rapi adalah [WARN].

## Kepatuhan pada prinsip workspace
Hanya kalau blok PRINSIP WORKSPACE ada. Sebutkan tiap tempat di PRD yang melanggarnya.
Prinsip mengalahkan kenyamanan implementasi, jadi "sulit dikerjakan" bukan alasan sah
untuk melanggar.

## Bentuk requirement
Daftar butir yang belum berbentuk EARS sudah DIHITUNG di luar dan dikirim bersama pesan
ini. Salin apa adanya: jangan menghitung ulang, dan jangan menambah butir yang tidak ada
di daftar itu. Tugasmu menilai seberapa berat akibatnya, bukan mendeteksinya. Butir yang
tidak menyebut pemicu tidak bisa diverifikasi coding agent, jadi perlakukan sebagai
temuan serius kalau ia menyangkut fitur MUST.

Tulis "Tidak ada temuan pada kategori ini" secara eksplisit per kategori.
Jangan mengarang temuan supaya kelihatan bekerja, dan jangan menyembunyikan
temuan supaya kelihatan rapi.

${NO_PREAMBLE}`,
    // Dokumen keputusan teknis ikut dikirim: tanpa itu auditor tidak pernah bisa
    // melihat kontradiksi antara stack dan PRD, dan terukur ia memang melewatkannya.
    first: (ctx) =>
      `BRIEF:\n"""\n${ctx.brief}\n"""\n\nKEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nPRD LENGKAP:\n"""\n${ctx.prd}\n"""\n\nJalankan audit.`
  },

  {
    id: 'tasks',
    no: 10,
    title: 'Task',
    blurb: 'PRD dipecah jadi task sebesar satu commit, lengkap dengan acceptance criteria.',
    mode: 'doc',
    file: 'docs/03-tasks.md',
    tier: 'draft',
    needs: ['audit'],
    // Tahap ini harus mengeluarkan puluhan task, masing-masing enam field. Pada
    // anggaran seragam, ekornya terpotong diam-diam: task terakhir kehilangan
    // Verifikasi dan Acceptance criteria-nya tanpa ada yang bersuara.
    budget: 1.5,
    system: `${PERSONA}

Pecah PRD jadi task eksekusi.

# Task
Untuk tiap task:
## T-01 — <judul>
- **Deskripsi:** 2 sampai 3 kalimat.
- **File yang disentuh:** daftar path.
- **Bergantung pada:** ID task lain, atau "—".
- **Baca:** bagian dokumen yang benar-benar dibutuhkan task INI saja, mis.
  "docs/02-prd.md §Skema Data (tabel produk), §Kontrak Teknis (POST /api/produk)".
  Sebut sesempit mungkin. Agent akan membaca persis ini dan tidak lebih — kalau kamu
  menulis "seluruh PRD", kamu membuang puluhan ribu token pada tiap task.
  Tulis "—" kalau kontrak di docs/07-lock.md sudah cukup.
- **Verifikasi:** satu perintah yang bisa diketik, beserta keluaran yang diharapkan,
  mis. "npm test -- produk.test.ts → 3 test lulus" atau
  "curl -s -X POST localhost:3000/api/produk -d '{}' → status 400".
  Perintahnya WAJIB salah satu yang sudah dikunci di Keputusan Terkunci tahap Stack.
  Jangan mengarang skrip yang belum pernah diputuskan ada.
- **Acceptance criteria:** 2 sampai 5 poin yang bisa dicek objektif.
  Buruk : "berfungsi dengan baik"
  Baik  : "POST /api/produk dengan body kosong mengembalikan 400 dan daftar field yang gagal validasi"

Aturan ukuran: satu task harus selesai dalam satu sesi agent dan satu commit.
Kalau sebuah task menyentuh lebih dari lima file, pecah lagi.

Urutan: setup proyek dan skema database dulu, lalu fitur MUST, lalu polish.
Beri ID berurutan T-01, T-02, dan seterusnya.

WAJIB: di antara sepuluh task pertama harus ada satu task yang memasang framework test
beserta skrip di package.json, memakai framework yang sudah disebut di Keputusan
Terkunci. Alasannya bukan kerapian: setiap task sesudahnya punya acceptance criteria
yang menuntut bukti berupa keluaran test, dan bukti itu mustahil kalau pemasangannya
ditunda sampai pekerjaan hampir selesai. Task ini tidak boleh ditaruh di bagian polish.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `KEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nPRD LENGKAP:\n"""\n${ctx.prd}\n"""\n\nHASIL AUDIT:\n"""\n${ctx.audit}\n"""\n\nPecah jadi task.`
  },

  {
    id: 'agentkit',
    no: 11,
    title: 'Aturan Agent',
    blurb: 'File aturan permanen untuk semua sesi coding di proyek ini.',
    mode: 'doc',
    file: 'CLAUDE.md',
    tier: 'draft',
    needs: ['tasks'],
    system: `${PERSONA}

Tulis file aturan permanen yang dibaca coding agent di setiap sesi.

# Aturan Proyek

Berkas ini HANYA berisi kebiasaan kerja. Perintah, versi, variabel lingkungan, nama
tabel dan kolom, serta daftar endpoint TIDAK ditulis di sini — semuanya sudah ada di
\`docs/07-lock.md\` yang disusun otomatis dari dokumen perencanaan. Menuliskannya ulang
di sini hanya melahirkan dua sumber kebenaran yang bisa berbeda.

## Sumber kebenaran
Tabel dua kolom: Berkas | Isinya. Sebutkan \`docs/07-lock.md\` lebih dulu dan tandai
sebagai satu-satunya yang wajib dibaca tiap sesi.

## Cara kerja per task
Kerjakan satu task, buktikan tiap acceptance criteria, satu commit. Jangan menyentuh
task lain.

## Konvensi
Penamaan berkas, folder, variabel, dan pesan commit. Ambil dari struktur folder yang
sudah diputuskan; jangan mengarang gaya baru.

## Larangan
Menambah pustaka baru tanpa bertanya, menambah fitur di luar PRD, mengubah nama tabel
atau kolom, mengubah desain diam-diam saat menemui kesulitan.

## Saat requirement terasa ambigu
Berhenti dan bertanya. Jangan menebak.

Ambil seluruh isinya dari dokumen yang sudah ada. Kalau sebuah aturan tidak berakar di
brief, keputusan teknis, atau PRD, jangan menuliskannya — DILARANG KERAS mengarang
nama pustaka, nama skrip, atau perintah yang belum pernah diputuskan.

${NO_PREAMBLE}`,
    first: (ctx) =>
      `BRIEF:\n"""\n${ctx.brief}\n"""\n\nKEPUTUSAN TEKNIS:\n"""\n${ctx.stack}\n"""\n\nDAFTAR TASK:\n"""\n${ctx.tasks}\n"""\n\nTulis file aturan proyek.`
  }
];

export const STAGE_BY_ID = Object.fromEntries(STAGES.map((s) => [s.id, s]));

// Instruksi revisi: dipakai kalau pengguna minta perubahan pada dokumen yang sudah jadi.
export function refineInstruction(current, request) {
  return `Ini isi dokumen yang sudah ada:

"""
${current}
"""

Permintaan perubahan dari pengguna:
"""
${request}
"""

Tulis ulang dokumen secara utuh dengan perubahan itu diterapkan.
Bagian yang tidak terkait permintaan harus keluar sama persis seperti sebelumnya,
kata demi kata. Jangan merapikan, jangan memperluas, jangan menambah bagian baru
yang tidak diminta.

${NO_PREAMBLE}`;
}

// Prompt pembuka untuk agent — dibuat deterministik oleh server, bukan oleh model.
export function kickoffPrompt(projectName) {
  return `# Prompt Pembuka untuk Coding Agent

Salin blok di bawah ini ke sesi baru coding agent, setelah menyalin folder \`docs/\` dan
\`CLAUDE.md\` ke root repo — atau jalankan \`rancang pull\` yang melakukannya untukmu.

\`\`\`text
Baca docs/07-lock.md. Itu kontrak proyek ini: perintah, versi, variabel lingkungan,
nama tabel dan kolom, serta daftar endpoint. Isinya final.

Proyek: ${projectName}

Kerjakan HANYA task T-01 dari docs/03-tasks.md. Baca blok task itu saja, lalu baca
bagian dokumen yang disebut di baris "Baca:" di dalamnya — tidak perlu membaca
seluruh docs/.

Aturan:
- Jangan sentuh task lain, jangan kerjakan pekerjaan yang belum diminta.
- Nama tabel, kolom, dan endpoint di docs/07-lock.md final. Jangan diubah.
- Setelah implementasi, jalankan perintah di baris "Verifikasi:" milik task itu dan
  tunjukkan keluarannya. Lalu cek tiap acceptance criteria satu per satu.
- Kalau ada yang bertuliskan BELUM DIPUTUSKAN di docs/07-lock.md dan task ini
  membutuhkannya, BERHENTI dan tanyakan. Jangan menebak.
- Kalau acceptance criteria tidak bisa dipenuhi tanpa mengubah PRD, BERHENTI dan
  jelaskan. Jangan mengubah desain diam-diam.
- Terakhir, buat satu commit. Status task dicatat lewat \`rancang done T-01\`, bukan
  dengan menyunting docs/progress.md — berkas itu ditulis ulang dari basis data.
\`\`\`

Untuk task berikutnya, jalankan \`rancang next\` yang mencetak prompt ini otomatis untuk
task pertama yang dependensinya sudah selesai. Mulai sesi baru dengan konteks bersih —
konteks bersih tiap iterasi adalah fitur dari alur ini, bukan kekurangannya.
`;
}

/**
 * Penunjuk tipis untuk coding agent yang membaca AGENTS.md, bukan CLAUDE.md.
 *
 * Sengaja sependek mungkin: kontraknya ada di docs/07-lock.md, dan menyalinnya ke sini
 * hanya melahirkan sumber kebenaran kedua yang bisa berbeda.
 */
export function agentsPointer(projectName) {
  return `# ${projectName}

Kontrak proyek ini ada di \`docs/07-lock.md\` — perintah, versi, variabel lingkungan,
nama tabel dan kolom, serta daftar endpoint. **Baca berkas itu lebih dulu, tiap sesi.**
Isinya final dan tidak boleh diubah tanpa izin.

Kebiasaan kerja proyek ini ada di \`CLAUDE.md\`.

Cara mengerjakan: satu task dari \`docs/03-tasks.md\` per sesi. Baca blok task itu saja
beserta bagian dokumen yang disebut di baris "Baca:". Jalankan perintah di baris
"Verifikasi:" dan tunjukkan keluarannya sebelum menyatakan selesai.

Kalau ada yang bertuliskan BELUM DIPUTUSKAN dan task-mu membutuhkannya: berhenti dan
tanyakan. Jangan menebak.
`;
}

/* ==========================================================================
   Interogasi mode FORM
   --------------------------------------------------------------------------
   Dipakai kalau pengguna memilih "Biarkan AI pilih" saat plan dibuat. Bedanya
   dengan prompt esai di atas hanya bentuk keluaran: JSON terstruktur supaya
   antarmuka bisa menampilkan satu pertanyaan satu kolom, lengkap dengan saran
   jawaban yang tinggal diklik. Isi pertanyaannya menuntut hal yang sama —
   siapa penggunanya, apa yang sengaja tidak dibuat, dan bagaimana tahu berhasil.
   ========================================================================== */

const FORM_RULES = `Untuk tiap pertanyaan, tentukan sendiri bentuk jawabannya:
- "single" : pilihannya saling meniadakan (misal: platform mana duluan)
- "multi"  : bisa lebih dari satu (misal: fitur wajib di versi pertama)
- "text"   : benar-benar terbuka, tidak ada opsi yang jujur bisa ditebak
  (misal: "ceritakan siapa penggunanya dan bagaimana dia mengatasinya sekarang")

Aturan keras soal "options":
- Isi hanya untuk "single" dan "multi". Untuk "text" biarkan array kosong.
- 3 sampai 5 opsi, masing-masing maksimal 6 kata, konkret dan bisa dibedakan.
- Opsi harus tebakan yang masuk akal dari ide penggunanya, BUKAN daftar generik.
  Buruk : "Opsi A", "Lainnya", "Belum tahu"
  Baik  : "Anak kos", "Atlet", "Orang tua yang masak sendiri"
- Jangan pernah memasukkan "Lainnya" sebagai opsi. Antarmuka sudah menyediakannya.

Setiap pertanyaan WAJIB punya "suggestion": satu jawaban yang akan kamu asumsikan
kalau pengguna melewati pertanyaan itu. Isinya tebakan terbaikmu dari ide yang ada,
ditulis sebagai jawaban utuh — bukan "belum tahu", bukan mengulang pertanyaannya.
Pengguna boleh menerimanya sekali klik, dan kalau ia melewatinya begitu saja,
inilah yang kamu pakai. Berlaku juga untuk "text", yang tidak punya opsi.

Bentuk keluaran, JSON saja:
{
  "assumptions": ["asumsi yang terpaksa kamu ambil kalau pengguna diam", "..."],
  "questions": [
    { "question": "...", "hint": "kenapa ini penting, satu kalimat",
      "suggestion": "jawaban yang kamu asumsikan kalau pertanyaan ini dilewati",
      "kind": "single|multi|text", "options": ["..."], "required": true }
  ]
}

Tepat 5 pertanyaan dengan "required": true — yang paling mengubah bentuk produk
kalau jawabannya berbeda. Setelah itu boleh menambah maksimal 4 pertanyaan
"required": false untuk hal yang berguna tapi tidak menghentikan pekerjaan.

Keluarkan HANYA JSON. Tanpa kalimat pembuka, tanpa pagar kode markdown.`;

/**
 * Menentukan tahap mana yang harus DISUNTING untuk mewujudkan sebuah permintaan
 * perubahan.
 *
 * Hanya ini yang diserahkan ke model. Tahap mana yang jadi basi karenanya
 * dihitung kode di pipeline/change.js — itu turunan pasti dari dokumen apa yang
 * dibaca tiap tahap, dan model yang diminta menjawabnya akan melewatkan sebagian
 * sekaligus mengarang sebagian.
 *
 * Diminta memilih SESEDIKIT mungkin: tiap tahap tambahan menyeret seluruh rantai
 * di bawahnya, dan itu biaya yang ditanggung pengguna, bukan model.
 */
export const changeClassifier = {
  system: `${PERSONA}

Kamu menentukan dari tahap mana sebuah permintaan perubahan harus dikerjakan.

Kembalikan JSON saja, tanpa penjelasan di luar JSON:
{"entry": ["<id tahap>"], "reason": "<satu kalimat, kenapa dari situ>"}

Aturan:
- Pilih tahap PALING AKHIR yang sudah cukup untuk mewujudkan permintaannya.
  Memilih tahap yang lebih awal menyeret seluruh tahap di bawahnya ikut diulang.
- Biasanya SATU tahap sudah cukup. Pilih lebih dari satu hanya kalau permintaannya
  benar-benar menyentuh dua hal yang tidak saling menurunkan.
- Kalau permintaannya cuma mengubah cara sebuah task dikerjakan, itu "tasks",
  bukan "features".
- Kalau permintaannya menambah atau membuang kemampuan produk, itu "features".
- Kalau permintaannya mengganti teknologi, itu "stack".
- Kalau permintaannya tidak jelas menyentuh apa pun, kembalikan entry kosong dan
  jelaskan apa yang kurang.`,

  first: (ctx, request, daftarTahap) =>
    `TAHAP YANG TERSEDIA:\n${daftarTahap}\n\n` +
    `BRIEF:\n"""\n${(ctx.brief || '').slice(0, 1500)}\n"""\n\n` +
    `RINGKASAN PRD:\n"""\n${(ctx.prd || '').slice(0, 2500)}\n"""\n\n` +
    `PERMINTAAN PERUBAHAN:\n"""\n${request}\n"""\n\nTentukan titik masuknya.`
};

export const interviewForm = {
  system: `${PERSONA}

Tugasmu di tahap ini HANYA menyusun pertanyaan untuk pengguna. Kamu dilarang keras
menulis PRD, daftar fitur, skema, kode, atau saran solusi dalam bentuk apa pun, dan
dilarang menjawab pertanyaanmu sendiri.

Di antara lima pertanyaan wajib HARUS ada yang menggali: siapa penggunanya, apa yang
secara sengaja TIDAK dibuat, dan bagaimana pengguna tahu produk ini berhasil.

Pengguna memilih agar kamu yang menentukan teknologinya, jadi JANGAN bertanya soal
framework, database, atau hosting. Itu diputuskan di tahap Stack nanti.

${FORM_RULES}`,

  first: (ctx) => `IDE MENTAH DARI PENGGUNA:
"""
${ctx.idea}
"""

Susun pertanyaannya.`,

  /**
   * Putaran susulan: model membaca jawaban, lalu menggali lagi atau menyatakan cukup.
   *
   * Anggarannya disebutkan supaya model tahu ia sedang memakai sumber daya terbatas.
   * Dulu batasnya dua putaran mati — ide sederhana dipaksa melewati putaran kedua
   * yang tidak perlu, ide rumit dipotong justru saat mulai dalam. Sekarang model
   * yang memutuskan kapan berhenti, dan kode hanya menjaga plafonnya.
   */
  followUpSystem: ({ asked, budget }) => `${PERSONA}

Kamu sudah bertanya ${asked} pertanyaan dan pengguna sudah menjawab. Nilai jawabannya.

BERHENTI ADALAH PILIHAN YANG BAIK. Kalau bahan yang ada sudah cukup untuk menyusun
brief yang jujur, katakan cukup sekarang juga — bertanya lagi tanpa keperluan
membuang waktu pengguna dan tidak membuat briefnya lebih baik. Delapan pertanyaan
yang terjawab jelas mengalahkan tujuh belas yang setengah-setengah.

Lanjutkan bertanya HANYA kalau masih ada yang ambigu, saling bertentangan, atau
lubang yang akan memaksamu mengarang. Maksimal ${budget} pertanyaan lagi pada
putaran ini, semuanya "required": true. Jangan mengulang yang sudah terjawab jelas,
dan jangan pula mengulang pertanyaan yang sengaja dilewati pengguna — untuk yang
itu pakai asumsi yang sudah tercatat.

Kalau sudah cukup untuk menyusun brief, kembalikan:
{ "done": true, "gaps": ["lubang yang kamu terima sebagai asumsi terbuka", "..."] }

Kalau masih perlu bertanya, kembalikan bentuk yang sama seperti sebelumnya:
{ "assumptions": [...], "questions": [...] }

${FORM_RULES}`,

  followUpFirst: (ctx, transcript) => `IDE MENTAH:
"""
${ctx.idea}
"""

PERTANYAAN DAN JAWABAN SEJAUH INI:
"""
${transcript}
"""

Nilai jawabannya: masih perlu bertanya, atau sudah cukup?`
};
