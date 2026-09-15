// Saran AI untuk satu node di roadmap: fitur, sub-fitur, atau task.
//
// Ini bukan "tulis ulang plan-nya". Ruang lingkupnya sengaja satu node, karena
// itu yang bisa ditinjau manusia dengan jujur dalam sepuluh detik — dan karena
// satu node berarti prompt kecil, yang penting ketika anggaran token terbatas.
//
// Yang dikembalikan model TIDAK pernah langsung disimpan. Ia mengisi formulir,
// pengguna menyuntingnya, lalu pengguna yang menekan simpan. Itu sebabnya modul
// ini memisahkan tiga hal: menyusun prompt, membersihkan jawaban, dan menyebut
// apa yang berubah. Ketiganya bebas basis data dan bebas jaringan, jadi bisa
// diuji tanpa memanggil model sama sekali.

const PRIORITAS = new Set(['MUST', 'SHOULD', 'LATER']);

/** Bentuk tiap jenis node: field apa saja yang boleh disarankan, dan batasnya. */
export const BENTUK = {
  feature: {
    label: 'fitur',
    teks: { title: 250, summary: 4000 },
    daftar: {},
    pilihan: { priority: PRIORITAS }
  },
  subfeature: {
    label: 'sub-fitur',
    teks: { title: 250, summary: 4000 },
    daftar: {},
    pilihan: {}
  },
  task: {
    label: 'task',
    teks: { title: 250, description: 4000, verify: 500 },
    // `read` ikut di sini sejak ia bisa disunting. Ia field yang paling menentukan
    // biaya konteks coding agent, dan justru yang paling sering lahir kosong atau
    // kelewat lebar — "seluruh PRD" pada tiap task berarti puluhan ribu token
    // terbuang berkali-kali.
    daftar: { files: [20, 200], deps: [30, 40], read: [12, 300], acceptance: [12, 300] },
    pilihan: {}
  }
};

export const JENIS = Object.keys(BENTUK);

/**
 * Mode saran.
 *
 * Dua mode berlawanan arah dengan sengaja. "Sederhanakan" untuk node yang tumbuh
 * jadi paragraf panjang sampai tidak ada yang membacanya; "perjelas" untuk node
 * yang terlalu ringkas sampai coding agent harus menebak. Menyediakan satu mode
 * saja berarti memaksa setengah kasus ke arah yang salah.
 */
export const MODE = {
  sederhanakan: {
    label: 'Sederhanakan',
    arahan: `Pendekkan dan jernihkan. Buang pengulangan, jargon, dan kalimat yang
tidak menambah keputusan apa pun. Pertahankan SELURUH fakta yang mengikat:
angka, nama berkas, nama endpoint, aturan, dan batasan. Kalau sesuatu hanya
bisa dipendekkan dengan membuang fakta, jangan dipendekkan.`
  },
  perjelas: {
    label: 'Perjelas',
    arahan: `Buat lebih konkret dan bisa diverifikasi. Ganti kata kabur
("cepat", "mudah", "sesuai kebutuhan") dengan yang terukur. Kalau ada yang
jelas-jelas hilang dan bisa disimpulkan dari konteks, tambahkan. Jangan
mengarang keputusan produk yang tidak berakar di dokumen.`
  },
  bebas: {
    label: 'Sesuai instruksi',
    arahan: `Ikuti instruksi pengguna di bawah. Kalau instruksinya bertentangan
dengan fakta di dokumen, ikuti instruksinya tapi jangan mengarang fakta baru.`
  }
};

const bersih = (s) =>
  String(s ?? '')
    .replace(/\*\*/g, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/`/g, '')
    .trim();

const potong = (s, n) => (s.length > n ? s.slice(0, n).trimEnd() : s);

/* ------------------------------------------------------------- prompt */

const JSON_SAJA = `Keluarkan HANYA satu objek JSON yang valid. Tanpa kalimat
pembuka, tanpa penjelasan setelahnya, tanpa pagar markdown.`;

/** Gambarkan bentuk jawaban yang diminta, apa adanya dari BENTUK. */
function bentukJawaban(kind) {
  const b = BENTUK[kind];
  const bagian = [
    ...Object.keys(b.teks).map((k) => `"${k}": "..."`),
    ...Object.keys(b.daftar).map((k) => `"${k}": ["...", "..."]`),
    ...Object.keys(b.pilihan).map((k) => `"${k}": "${[...b.pilihan[k]].join('" | "')}"`)
  ];
  return `{${bagian.join(', ')}, "alasan": "satu kalimat, apa yang kamu ubah dan kenapa"}`;
}

/** Tuliskan node apa adanya supaya model melihat persis yang dilihat pengguna. */
export function nodeSebagaiTeks(kind, node = {}) {
  const b = BENTUK[kind];
  const baris = [];

  for (const k of Object.keys(b.teks)) {
    const v = String(node[k] ?? '').trim();
    baris.push(`${k}: ${v || '(kosong)'}`);
  }
  for (const k of Object.keys(b.daftar)) {
    const v = Array.isArray(node[k]) ? node[k].filter(Boolean) : [];
    baris.push(`${k}:${v.length ? '\n' + v.map((x) => `  - ${x}`).join('\n') : ' (kosong)'}`);
  }
  for (const k of Object.keys(b.pilihan)) {
    const v = String(node[k] ?? '').trim();
    baris.push(`${k}: ${v || '(kosong)'}`);
  }

  return baris.join('\n');
}

/**
 * Susun prompt untuk satu node.
 *
 * Konteks sengaja dipangkas ketat. Mengirim seluruh PRD 68 KB untuk memperbaiki
 * satu judul sub-fitur adalah cara termahal untuk mendapat jawaban yang sama.
 */
export function buildSuggestPrompt({
  kind,
  mode = 'sederhanakan',
  instruksi = '',
  node = {},
  induk = '',
  saudara = [],
  brief = '',
  kutipan = ''
}) {
  if (!BENTUK[kind]) throw new Error(`Jenis node "${kind}" tidak dikenal`);
  const m = MODE[mode] || MODE.sederhanakan;
  const b = BENTUK[kind];

  const system = `Kamu senior product engineer yang merapikan satu ${b.label} di
roadmap sebuah proyek perangkat lunak. Bahasa Indonesia. Pembacanya coding agent
dan pemilik produk, bukan investor.

${m.arahan}

Aturan yang berlaku untuk semua mode:
- Ubah HANYA ${b.label} yang dikirim. Jangan menyinggung node lain.
- Kembalikan SELURUH field, termasuk yang tidak kamu ubah — kirim nilainya apa adanya.
- Jangan mengarang nama berkas, kode task, endpoint, atau angka yang tidak ada di konteks.
- Kalau menurutmu sudah baik dan tidak perlu diubah, kembalikan isinya persis sama
  dan katakan begitu di "alasan". Itu jawaban yang sah.

Bentuk jawaban: ${bentukJawaban(kind)}

${JSON_SAJA}`;

  const bagian = [];
  if (brief.trim()) bagian.push(`RINGKAS PROYEK:\n"""\n${potong(brief.trim(), 1200)}\n"""`);
  if (kutipan.trim()) bagian.push(`POTONGAN DOKUMEN YANG RELEVAN:\n"""\n${potong(kutipan.trim(), 2500)}\n"""`);
  if (induk) bagian.push(`Node ini berada di bawah: ${induk}`);
  if (saudara.length) {
    bagian.push(
      `Tetangga sebaris (jangan tumpang tindih dengannya):\n` +
        saudara.slice(0, 12).map((s) => `  - ${s}`).join('\n')
    );
  }

  bagian.push(`${b.label.toUpperCase()} YANG DIRAPIKAN:\n"""\n${nodeSebagaiTeks(kind, node)}\n"""`);

  if (mode === 'bebas' && instruksi.trim()) {
    bagian.push(`INSTRUKSI PENGGUNA:\n"""\n${potong(instruksi.trim(), 1000)}\n"""`);
  } else if (instruksi.trim()) {
    bagian.push(`Catatan tambahan dari pengguna:\n"""\n${potong(instruksi.trim(), 1000)}\n"""`);
  }

  return { system, user: bagian.join('\n\n') };
}

/* --------------------------------------------------------- pembersihan */

/**
 * Ambil hanya yang sah dari jawaban model.
 *
 * Yang ditolak dicatat di `dibuang`, tidak dibuang diam-diam. Perbedaannya nyata:
 * model yang mengarang kode dependensi menghasilkan formulir yang terlihat benar
 * sampai pengguna menyimpannya, dan sesudah itu tidak ada lagi jejak bahwa saran
 * itu pernah salah.
 */
export function normalizeSuggestion(kind, raw, { kodeSah = null, kodeSendiri = '' } = {}) {
  const b = BENTUK[kind];
  if (!b) throw new Error(`Jenis node "${kind}" tidak dikenal`);

  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const saran = {};
  const dibuang = [];

  for (const [k, batas] of Object.entries(b.teks)) {
    if (!(k in src)) continue;
    const v = potong(bersih(src[k]), batas);
    if (v) saran[k] = v;
  }

  for (const [k, [maksItem, maksPanjang]] of Object.entries(b.daftar)) {
    if (!(k in src)) continue;
    const masuk = Array.isArray(src[k]) ? src[k] : String(src[k] || '').split('\n');
    const keluar = [];

    for (const item of masuk) {
      const v = potong(bersih(item), maksPanjang);
      if (!v || keluar.includes(v)) continue;
      keluar.push(v);
      if (keluar.length >= maksItem) break;
    }
    saran[k] = keluar;
  }

  // Dependensi tidak boleh dikarang, dan tidak boleh menunjuk dirinya sendiri —
  // task yang bergantung pada dirinya membuat urutan pengerjaan tidak terpecahkan.
  if (saran.deps) {
    const sendiri = String(kodeSendiri || '').toUpperCase();
    const sah = [];
    for (const d of saran.deps) {
      const kode = d.toUpperCase().match(/T-\d+/)?.[0] || d.toUpperCase();
      if (kode === sendiri) {
        dibuang.push(`deps "${d}" menunjuk task ini sendiri`);
        continue;
      }
      if (kodeSah && !kodeSah.has(kode)) {
        dibuang.push(`deps "${d}" bukan kode task yang ada`);
        continue;
      }
      if (!sah.includes(kode)) sah.push(kode);
    }
    saran.deps = sah;
  }

  for (const [k, pilihan] of Object.entries(b.pilihan)) {
    if (!(k in src)) continue;
    const v = bersih(src[k]).toUpperCase();
    if (pilihan.has(v)) saran[k] = v;
    else if (v) dibuang.push(`${k} "${src[k]}" bukan pilihan yang dikenal`);
  }

  const alasan = potong(bersih(src.alasan || src.reason || src.catatan || ''), 400);

  return { saran, alasan, dibuang };
}

/**
 * Field mana saja yang benar-benar berubah.
 *
 * Dipakai antarmuka untuk menandai apa yang perlu dilihat. Model yang menjawab
 * "sudah baik" dan mengembalikan isi yang sama persis akan menghasilkan daftar
 * kosong — dan itu harus terlihat sebagai "tidak ada usulan perubahan", bukan
 * sebagai saran yang menunggu disetujui.
 */
export function ringkasPerubahan(kind, sebelum = {}, sesudah = {}) {
  const b = BENTUK[kind];
  if (!b) return [];

  const sama = (a, c) => {
    if (Array.isArray(a) || Array.isArray(c)) {
      const x = (Array.isArray(a) ? a : []).map((v) => String(v).trim());
      const y = (Array.isArray(c) ? c : []).map((v) => String(v).trim());
      return x.length === y.length && x.every((v, i) => v === y[i]);
    }
    return String(a ?? '').trim() === String(c ?? '').trim();
  };

  const berubah = [];
  for (const k of [...Object.keys(b.teks), ...Object.keys(b.daftar), ...Object.keys(b.pilihan)]) {
    if (!(k in sesudah)) continue;
    if (!sama(sebelum[k], sesudah[k])) berubah.push(k);
  }
  return berubah;
}
