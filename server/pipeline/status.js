// Laporan kesiapan plan: satu berkas yang menjawab satu pertanyaan — apakah plan
// ini aman dikerjakan sekarang, dan kalau belum, apa yang kurang.
//
// Alasannya konkret dan terukur. Sebuah plan yang berhenti di gerbang Audit tetap
// bisa diekspor: .zip-nya 41,9 KB, berisi PRD 58 KB dengan 14 fitur, dan tampak
// lengkap. Di dalamnya NOL task, docs/tasks.json berisi daftar kosong, dan empat
// temuan [BLOCKER] yang belum dibereskan. Coding agent yang menerima .zip itu
// tidak punya satu pun cara mengetahui bahwa plan-nya belum selesai — dan yang
// paling mungkin terjadi: ia mulai menulis kode dari PRD yang bertentangan
// dengan dirinya sendiri.
//
// Seluruh isi berkas ini disusun KODE dari basis data, bukan model. Laporan
// kesiapan yang ditulis model tidak bisa dipercaya untuk melaporkan bahwa
// pekerjaan model itu sendiri belum beres.

/**
 * Baca temuan dari dokumen audit.
 *
 * Bentuk judulnya dikunci prompt tahap Audit: "### 1. [BLOCKER] Judulnya".
 * Gerbang kunci tahap sudah membaca pola yang sama; di sini badannya ikut diambil
 * supaya temuan bisa ditampilkan dan ditindaklanjuti satu per satu, bukan cuma
 * dihitung.
 */
export function parseFindings(auditMarkdown = '') {
  const teks = String(auditMarkdown || '');
  const pola = /^#{2,4}\s*(\d+)?\.?\s*\[(BLOCKER|WARN|INFO)\]\s*(.+)$/gim;

  const kepala = [...teks.matchAll(pola)];
  return kepala.map((m, i) => {
    const mulai = m.index + m[0].length;
    const akhir = i + 1 < kepala.length ? kepala[i + 1].index : teks.length;
    const badan = teks.slice(mulai, akhir).trim();

    // "Dampak:" dipisah karena itu bagian yang menjelaskan KENAPA ini menghentikan
    // pekerjaan — kalimat yang paling menentukan saat pengguna memutuskan urutan.
    const dampak = badan.match(/^\s*Dampak\s*:\s*([\s\S]*)$/im);

    return {
      no: Number(m[1] || i + 1),
      severity: m[2].toUpperCase(),
      title: m[3].trim().replace(/\s*[*_`]+\s*$/, ''),
      body: badan,
      impact: dampak ? dampak[1].trim() : ''
    };
  });
}

/**
 * Keputusan yang masih menggantung di PRD.
 *
 * Tahap-tahap menulis "BELUM DIPUTUSKAN" apa adanya ketika interogasi tidak
 * pernah menanyakannya — itu perilaku yang benar, jauh lebih baik daripada
 * mengarang. Yang salah adalah kalau penanda itu cuma tenggelam di dalam dokumen
 * 58 KB dan tidak pernah dihitung oleh siapa pun.
 */
export function openDecisions(markdown = '') {
  const out = [];
  const terlihat = new Set();

  for (const baris of String(markdown || '').split('\n')) {
    if (!/BELUM DIPUTUSKAN/i.test(baris)) continue;

    const bersih = baris
      .replace(/^\s*[-*|]\s*/, '')
      .replace(/\s*\|\s*/g, ' | ')
      .replace(/[*`]/g, '')
      .trim();
    if (!bersih || terlihat.has(bersih)) continue;
    terlihat.add(bersih);

    // Dua jenis yang sangat berbeda tercampur di bawah penanda yang sama.
    //
    // "Di luar cakupan fitur ini: … BELUM DIPUTUSKAN" adalah catatan bahwa sesuatu
    // sengaja TIDAK dibangun — tidak menghalangi siapa pun. Sementara baris seperti
    // "pesan | BELUM DIPUTUSKAN" pada tabel error, atau yang menulis "wajib
    // ditanyakan sebelum X ditulis", benar-benar menghentikan penulisan satu berkas.
    // Menyatukan keduanya membuat daftar 39 baris yang tidak ada yang membacanya.
    //
    // Penandanya harus HURUF BESAR untuk cabang tabel: "belum diputuskan" dengan
    // huruf kecil dipakai di kalimat biasa seperti "Cetak struk belum diputuskan.
    // Tidak dipasang." — itu catatan bahwa sesuatu sengaja tidak dibangun, bukan
    // keputusan yang menahan sebuah berkas.
    const mendesak =
      /wajib ditanyakan|sebelum .* ditulis|tidak boleh diisi teks karangan/i.test(baris) ||
      (!/^\s*[-*]?\s*di luar cakupan/i.test(baris) && baris.includes('|') && baris.includes('BELUM DIPUTUSKAN'));

    out.push({ teks: bersih, mendesak });
  }

  return out;
}

const HITUNG = (n, satuan) => `${n} ${satuan}`;

/**
 * Susun docs/00-status.md.
 *
 * Ditulis untuk DUA pembaca sekaligus, dan urutannya ditentukan oleh pembaca
 * kedua: coding agent membaca dari atas dan sering berhenti di layar pertama,
 * jadi vonisnya diletakkan di baris pertama — bukan di bawah tabel.
 */
export function buildStatus({
  plan = {},
  stages = [],
  findings = [],
  keputusan = [],
  counts = { features: 0, subfeatures: 0, tasks: 0, done: 0 },
  tasksBerverifikasi = 0
} = {}) {
  const blocker = findings.filter((f) => f.severity === 'BLOCKER');
  const warn = findings.filter((f) => f.severity === 'WARN');

  const terkunci = stages.filter((s) => s.status === 'locked');
  const belum = stages.filter((s) => s.status !== 'locked');
  const basi = stages.filter((s) => s.stale);
  const terpotong = stages.filter((s) => s.truncated);

  // Vonis kesiapan memperhitungkan EMPAT keadaan, bukan tiga.
  //
  // Dua yang terakhir ditambahkan setelah terukur pada plan nyata:
  //
  //   basi      — dokumen masukannya sudah berubah sesudah tahap ini dijalankan.
  //               Pada uji nyata, `flows` dan `design` duduk sebagai locked
  //               SEKALIGUS basi, dan plan tetap melaju. Tahap terkunci yang
  //               masukannya sudah berubah bukan tahap yang selesai; ia tahap
  //               yang kebetulan belum diperiksa ulang.
  //
  //   terpotong — jawaban model kena batas panjang. docs/03-tasks.md yang
  //               terpotong menghasilkan task terakhir tanpa Verifikasi dan tanpa
  //               Acceptance criteria, dan sebelumnya itu tetap dinyatakan SIAP.
  //
  // Keduanya bisa dipastikan dari basis data, jadi keduanya dipastikan — bukan
  // ditampilkan sebagai catatan di tengah dokumen yang boleh dilewati pembacanya.
  const siap =
    blocker.length === 0 && counts.tasks > 0 && belum.length === 0 && basi.length === 0 && terpotong.length === 0;

  const baris = [];
  baris.push('# Status kesiapan plan');
  baris.push('');
  baris.push('<!-- Disusun otomatis oleh Rancang dari basis data, bukan oleh model.');
  baris.push('     JANGAN disunting tangan: isinya ditulis ulang setiap kali plan berubah. -->');
  baris.push('');

  // Vonis, dalam satu kalimat, sebelum apa pun yang lain.
  if (siap) {
    baris.push('## SIAP DIKERJAKAN');
    baris.push('');
    baris.push(
      `Seluruh ${stages.length} tahap terkunci, tidak ada temuan [BLOCKER] yang tersisa, dan ada ${HITUNG(counts.tasks, 'task')} siap dikerjakan.`
    );
  } else {
    baris.push('## BELUM SIAP DIKERJAKAN');
    baris.push('');
    baris.push('**Jangan mulai menulis kode produksi dari plan ini.** Alasannya di bawah.');
  }
  baris.push('');

  /* ---------------------------------------------------------------- alasan */

  if (!siap) {
    baris.push('### Yang menghalangi');
    baris.push('');
    if (blocker.length) {
      baris.push(
        `- **${HITUNG(blocker.length, 'temuan [BLOCKER]')} belum dibereskan.** Audit menemukan pertentangan di dalam dokumen plan ini sendiri. Menuruti satu dokumen berarti melanggar dokumen lain, jadi ini harus diputuskan manusia lebih dulu:`
      );
      for (const f of blocker) baris.push(`  ${f.no}. ${f.title}`);
    }
    if (!counts.tasks) {
      baris.push(
        '- **Belum ada satu task pun.** Tahap Task belum pernah menghasilkan `docs/03-tasks.md`, jadi `docs/tasks.json` berisi daftar kosong. Tidak ada pekerjaan yang bisa diambil dari plan ini.'
      );
    }
    if (belum.length) {
      baris.push(
        `- **${HITUNG(belum.length, 'tahap')} belum terkunci:** ${belum.map((s) => s.title || s.id).join(', ')}. Dokumen dari tahap yang belum terkunci masih bisa berubah bentuk.`
      );
    }
    if (basi.length) {
      baris.push(
        `- **${HITUNG(basi.length, 'tahap')} ditandai basi:** ${basi.map((s) => s.title || s.id).join(', ')}. Masukannya berubah sesudah tahap itu dijalankan, jadi isinya belum tentu sejalan lagi. Jalankan ulang tahap-tahap itu, lalu kunci.`
      );
    }
    if (terpotong.length) {
      baris.push(
        `- **${HITUNG(terpotong.length, 'tahap')} jawabannya terpotong batas panjang:** ${terpotong.map((s) => s.title || s.id).join(', ')}. Bagian akhir dokumennya kemungkinan hilang — pada daftar task, itu berarti task terakhir kehilangan perintah verifikasi dan acceptance criteria-nya. Jalankan ulang tahap itu, atau naikkan MAX_TOKENS.`
      );
    }
    baris.push('');
  }

  /* ----------------------------------------------------------------- angka */

  baris.push('## Isi plan ini');
  baris.push('');
  baris.push('| | Jumlah |');
  baris.push('|---|---|');
  baris.push(`| Tahap terkunci | ${terkunci.length} dari ${stages.length} |`);
  baris.push(`| Fitur | ${counts.features} |`);
  baris.push(`| Sub-fitur | ${counts.subfeatures} |`);
  baris.push(`| Task | ${counts.tasks} |`);
  if (counts.tasks) {
    baris.push(`| Task dengan perintah verifikasi | ${tasksBerverifikasi} dari ${counts.tasks} |`);
    baris.push(`| Task selesai | ${counts.done} dari ${counts.tasks} |`);
  }
  baris.push(`| Tahap basi | ${basi.length} |`);
  if (terpotong.length) baris.push(`| Tahap yang jawabannya terpotong | ${terpotong.length} |`);
  baris.push(`| Temuan BLOCKER | ${blocker.length} |`);
  baris.push(`| Temuan WARN | ${warn.length} |`);
  baris.push(
    `| Keputusan yang menahan penulisan berkas | ${keputusan.filter((k) => k.mendesak).length} dari ${keputusan.length} |`
  );
  baris.push('');

  /* ------------------------------------------------------------- keputusan */

  if (keputusan.length) {
    const mendesak = keputusan.filter((k) => k.mendesak);
    const sisa = keputusan.filter((k) => !k.mendesak);

    baris.push('## Keputusan yang belum diambil');
    baris.push('');
    baris.push(
      'Dokumen plan menandai hal-hal berikut sebagai BELUM DIPUTUSKAN. Itu ditulis apa adanya dan bukan kesalahan — mengarang jawabannya jauh lebih merugikan. Tapi tidak satu pun boleh ditebak oleh coding agent.'
    );
    baris.push('');

    if (mendesak.length) {
      baris.push(`### Menghentikan penulisan berkas (${mendesak.length})`);
      baris.push('');
      baris.push('Ini yang harus dijawab lebih dulu. Tiap barisnya menahan satu berkas atau satu layar:');
      baris.push('');
      for (const k of mendesak.slice(0, 30)) baris.push(`- ${k.teks}`);
      if (mendesak.length > 30) baris.push(`- _…dan ${mendesak.length - 30} lagi._`);
      baris.push('');
    }

    if (sisa.length) {
      baris.push(`### Disebut tapi tidak menghalangi (${sisa.length})`);
      baris.push('');
      baris.push('Sebagian besar adalah catatan bahwa sesuatu sengaja TIDAK dibangun. Tidak perlu dijawab sekarang.');
      baris.push('');
      for (const k of sisa.slice(0, 15)) baris.push(`- ${k.teks}`);
      if (sisa.length > 15) baris.push(`- _…dan ${sisa.length - 15} lagi._`);
      baris.push('');
    }
  }

  /* ----------------------------------------------------- aturan buat agent */

  baris.push('## Kalau kamu coding agent yang membaca .zip ini');
  baris.push('');
  if (siap) {
    baris.push('1. Mulai dari `docs/tasks.json` — urutan pengerjaan yang aman ada di field `urutan`.');
    baris.push('2. Untuk tiap task, baca berkas yang disebut `read` sebelum menulis kode.');
    baris.push('3. Jalankan perintah di `verify` sebelum menyatakan sebuah task selesai.');
    baris.push('4. `docs/07-lock.md` mengikat: nama berkas, rute, dan kontrak di sana tidak boleh diubah sepihak.');
  } else {
    baris.push('1. **Berhenti.** Jangan menulis kode produksi, dan jangan menebak isi keputusan yang belum diambil.');
    baris.push('2. Baca `docs/04-audit.md` — di situ tiap pertentangan dijelaskan berikut dampaknya.');
    baris.push(
      '3. Sampaikan daftar keputusan di atas ke pemilik produk. Satu jawaban manusia di sini menghemat pekerjaan yang salah arah berjam-jam.'
    );
    baris.push(
      '4. Kalau kamu tetap diminta mengerjakan sesuatu, kerjakan hanya bagian yang tidak disentuh satu pun temuan [BLOCKER], dan katakan bagian mana yang kamu lewati.'
    );
  }
  baris.push('');

  baris.push(`_Plan: ${plan.name || '(tanpa nama)'} · disusun ${new Date().toISOString()}_`);
  baris.push('');

  return baris.join('\n');
}
