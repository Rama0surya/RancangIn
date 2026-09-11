// Rincian fitur → sub-fitur → task, dan indeks task yang bisa dibaca mesin.
//
// Bebas basis data dan jaringan supaya bisa diuji di selftest.mjs — alasan yang
// sama seperti lock.js, ears.js, change.js, dan repo.js.
//
// ---------------------------------------------------------------------------
// Kenapa ada
//
// Sub-fitur sudah lama dihasilkan model dan disimpan, tapi terukur NOL kemunculan
// di dokumen mana pun: ia tidak pernah ikut ke dalam .zip. Panggilan modelnya
// dibayar, hasilnya cuma jadi gambar di layar Roadmap lalu hilang. Berkas ini
// yang mengeluarkannya.
//
// Dua keluaran, dua pembaca yang berbeda:
//
//   docs/08-rincian.md  untuk MANUSIA dan model yang membaca prosa. Menjawab
//                       "kemampuan ini terdiri dari apa saja, dan task mana yang
//                       mewujudkannya".
//
//   docs/tasks.json     untuk MESIN. Zip ini berisi ratusan kilobita prosa, dan
//                       agent berkonteks kecil harus mengurai 42 KB markdown
//                       hanya untuk menemukan satu task beserta dependensinya.
//                       Indeks ini membuatnya jadi satu pembacaan yang pasti —
//                       itulah yang membuat model murah pun sanggup mengeksekusi.
//
// Keduanya disusun KODE, bukan ditulis model. Isinya karena itu tidak bisa
// melenceng dari yang tampil di Roadmap, dan tidak menambah satu pun panggilan.
// ---------------------------------------------------------------------------

const PERINGATAN = [
  '<!-- Disusun otomatis dari basis data Rancang. JANGAN disunting tangan:',
  '     suntingannya hilang begitu fitur, sub-fitur, atau task berubah.',
  '     Sunting lewat tab Roadmap atau Fitur & Task. -->'
].join('\n');

const bersih = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Kelompokkan task per fitur dan per sub-fitur, tanpa kehilangan yang lepas. */
function kelompokkan({ features, subfeatures, tasks }) {
  const subPerFitur = new Map();
  for (const s of subfeatures || []) {
    if (!subPerFitur.has(s.feature_id)) subPerFitur.set(s.feature_id, []);
    subPerFitur.get(s.feature_id).push(s);
  }

  const taskPerFitur = new Map();
  const taskPerSub = new Map();
  const lepas = [];

  for (const t of tasks || []) {
    if (t.subfeatureId) {
      if (!taskPerSub.has(t.subfeatureId)) taskPerSub.set(t.subfeatureId, []);
      taskPerSub.get(t.subfeatureId).push(t);
    }
    if (t.featureId) {
      if (!taskPerFitur.has(t.featureId)) taskPerFitur.set(t.featureId, []);
      taskPerFitur.get(t.featureId).push(t);
    } else {
      lepas.push(t);
    }
  }

  return { subPerFitur, taskPerFitur, taskPerSub, lepas };
}

/**
 * Dokumen rincian untuk dibaca orang.
 *
 * Task yang tidak terikat sub-fitur mana pun TIDAK disembunyikan. Menyembunyikannya
 * membuat dokumen terlihat rapi sambil menyesatkan: pekerjaan itu tetap harus
 * dikerjakan, dan yang membacanya berhak tahu ia belum dipetakan.
 */
export function buildBreakdown({ features = [], subfeatures = [], tasks = [] }) {
  const { subPerFitur, taskPerFitur, taskPerSub, lepas } = kelompokkan({ features, subfeatures, tasks });

  const baris = ['# Rincian fitur', '', PERINGATAN, ''];

  const total = tasks.length;
  const terpetakan = tasks.filter((t) => t.subfeatureId).length;
  baris.push(
    `${features.length} fitur · ${subfeatures.length} sub-fitur · ${total} task ` +
      `(${terpetakan} sudah terpetakan ke sub-fitur)`
  );
  baris.push('');

  for (const f of features) {
    baris.push(`## ${f.title}${f.priority ? `  [${f.priority}]` : ''}`);
    if (bersih(f.summary)) baris.push('', bersih(f.summary));

    const subs = subPerFitur.get(f.id) || [];
    const taskFitur = taskPerFitur.get(f.id) || [];

    if (!subs.length) {
      baris.push('', '_Belum dipecah jadi sub-fitur._');
      if (taskFitur.length) {
        baris.push('', `Task: ${taskFitur.map((t) => t.code).join(', ')}`);
      }
      baris.push('');
      continue;
    }

    for (const s of subs) {
      baris.push('', `### ${s.title}`);
      if (bersih(s.summary)) baris.push(bersih(s.summary));

      const st = taskPerSub.get(s.id) || [];
      if (st.length) {
        baris.push('');
        for (const t of st) baris.push(`- \`${t.code}\` ${t.title}`);
        baris.push('', `Selesai bila seluruh task di atas terverifikasi.`);
      } else {
        baris.push('', '_Belum ada task yang dikaitkan ke sub-fitur ini._');
      }
    }

    // Task milik fitur ini yang belum masuk sub-fitur mana pun.
    const sisa = taskFitur.filter((t) => !t.subfeatureId);
    if (sisa.length) {
      baris.push('', `### Belum dipetakan ke sub-fitur`);
      for (const t of sisa) baris.push(`- \`${t.code}\` ${t.title}`);
    }
    baris.push('');
  }

  if (lepas.length) {
    baris.push('## Pekerjaan lintas fitur', '');
    baris.push('Task yang tidak melekat pada satu fitur tertentu — biasanya penyiapan awal.', '');
    for (const t of lepas) baris.push(`- \`${t.code}\` ${t.title}`);
    baris.push('');
  }

  return baris.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/**
 * Indeks task yang bisa dibaca mesin.
 *
 * Sengaja MEMBAWA ISI, bukan sekadar menunjuk: `read`, `verify`, dan `acceptance`
 * ikut di sini supaya agent bisa mengerjakan satu task tanpa membuka satu pun
 * berkas markdown. Rujukan `docs/03-tasks.md` tetap disertakan untuk yang butuh
 * konteks lebih panjang.
 */
export function buildTaskIndex({ features = [], subfeatures = [], tasks = [] }) {
  const namaFitur = new Map(features.map((f) => [f.id, f.title]));
  const namaSub = new Map(subfeatures.map((s) => [s.id, s.title]));

  const data = {
    catatan:
      'Disusun otomatis dari basis data Rancang. Indeks ini cukup untuk mengerjakan satu task ' +
      'tanpa membaca docs/03-tasks.md. Jangan disunting tangan.',
    dibuat: new Date().toISOString(),
    ringkasan: {
      fitur: features.length,
      subfitur: subfeatures.length,
      task: tasks.length,
      selesai: tasks.filter((t) => t.status === 'done').length
    },
    // Urutan pengerjaan yang aman: dependensi selalu lebih dulu.
    urutan: urutanAman(tasks),
    tasks: tasks.map((t) => ({
      code: t.code,
      title: t.title,
      status: t.status,
      feature: namaFitur.get(t.featureId) || null,
      subfeature: namaSub.get(t.subfeatureId) || null,
      deps: t.deps || [],
      files: t.files || [],
      read: t.read || [],
      verify: t.verify || '',
      acceptance: t.acceptance || []
    }))
  };

  return JSON.stringify(data, null, 2) + '\n';
}

/**
 * Urutan pengerjaan yang menghormati dependensi.
 *
 * Kalau ada lingkaran dependensi, sisanya tetap dikeluarkan apa adanya di
 * belakang — menolak menghasilkan urutan sama sekali hanya membuat indeksnya
 * tidak berguna justru pada plan yang paling perlu diperiksa.
 */
export function urutanAman(tasks = []) {
  const belum = new Map((tasks || []).map((t) => [t.code, new Set(t.deps || [])]));
  const ada = new Set(belum.keys());
  const keluar = [];

  let bergerak = true;
  while (belum.size && bergerak) {
    bergerak = false;
    for (const [code, deps] of [...belum]) {
      const menunggu = [...deps].filter((d) => ada.has(d) && belum.has(d));
      if (!menunggu.length) {
        keluar.push(code);
        belum.delete(code);
        bergerak = true;
      }
    }
  }

  // Sisa berarti saling menunggu. Dikeluarkan berurutan supaya tetap bisa dipakai.
  for (const code of belum.keys()) keluar.push(code);
  return keluar;
}
