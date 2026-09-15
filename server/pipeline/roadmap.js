// Urutan pengerjaan, dihitung dari graf dependensi task.
//
// Bebas basis data dan jaringan supaya bisa diuji langsung di selftest.mjs —
// alasan yang sama seperti graph.js, ears.js, lock.js, dan crosscheck.js.
//
// ---------------------------------------------------------------------------
// Kenapa ada
//
// Tab "Roadmap" menggambar pohon kepemilikan: Plan -> Fitur -> Sub-fitur. Setiap
// garis di dalamnya adalah garis kepemilikan, dan tidak ada satu pun garis yang
// berarti "yang ini harus selesai dulu". Penanda "Fase 1/2/3" di kartunya diambil
// dari prioritas MUST/SHOULD/LATER — dan prioritas bukan urutan. Dua fitur MUST
// tampil berdampingan sebagai "Fase 1" seolah bisa dikerjakan bersamaan, padahal
// yang satu bisa sepenuhnya tertahan oleh task milik yang lain.
//
// Bahannya sebenarnya sudah ada sejak lama dan tinggal dipakai: kolom `deps_json`
// tiap task, sudah dirapikan normalizeGraph() sampai bebas siklus dan bebas rujukan
// menggantung. docs/tasks.json bahkan sudah memuat `urutan` hasil topological sort.
// Tidak ada satu pun tampilan yang membacanya.
//
// ---------------------------------------------------------------------------
// Kenapa gelombang, bukan tanggal
//
// Tidak pernah ada satu pun pertanyaan interogasi yang menanyakan berapa lama
// sebuah task. Menampilkan "3 hari" berarti melanggar aturan paling dasar proyek
// ini — jangan menambal ketidaktahuan dengan karangan yang terdengar meyakinkan.
//
// Yang bisa dipastikan dari graf cuma dua: URUTAN dan JUMLAH. Itu yang dikeluarkan
// di sini. Gelombang 3 berarti "tidak mungkin dimulai sebelum dua putaran sebelumnya
// tuntas, seberapa banyak pun orang yang dikerahkan" — pernyataan yang benar tanpa
// perlu tahu kecepatan siapa pun.
// ---------------------------------------------------------------------------

/**
 * Gelombang eksekusi tiap task.
 *
 * level(t) = 0 kalau tidak punya dependensi yang masih ada,
 *            1 + max(level(dep)) selain itu.
 *
 * Dependensi ke kode yang tidak ada diabaikan. normalizeGraph() sudah membuang yang
 * menggantung; ini jaring kedua supaya modul tetap benar kalau dipanggil dengan
 * daftar mentah.
 */
export function executionLayers(tasks = []) {
  const byCode = new Map(tasks.map((t) => [t.code, t]));
  const level = new Map();

  const hitung = (code, jejak = new Set()) => {
    if (level.has(code)) return level.get(code);
    // Siklus sisa: perlakukan sebagai akar, jangan menggantung selamanya.
    if (jejak.has(code)) return 0;
    jejak.add(code);

    const deps = (byCode.get(code)?.deps || []).filter((d) => byCode.has(d));
    const v = deps.length ? 1 + Math.max(...deps.map((d) => hitung(d, jejak))) : 0;
    jejak.delete(code);
    level.set(code, v);
    return v;
  };

  for (const t of tasks) hitung(t.code);

  const dalam = tasks.length ? Math.max(...level.values()) + 1 : 0;
  const waves = Array.from({ length: dalam }, () => []);
  for (const t of tasks) waves[level.get(t.code)].push(t);

  return { level, waves };
}

/**
 * Rantai dependensi terpanjang.
 *
 * Inilah yang menentukan panjang proyek: memperpendek rantai ini memperpendek
 * seluruhnya, sementara mempercepat task di luarnya tidak mengubah apa pun.
 */
export function criticalPath(tasks = []) {
  const byCode = new Map(tasks.map((t) => [t.code, t]));
  const memo = new Map();

  const rantai = (code, jejak = new Set()) => {
    if (memo.has(code)) return memo.get(code);
    if (jejak.has(code)) return [code];
    jejak.add(code);

    const deps = (byCode.get(code)?.deps || []).filter((d) => byCode.has(d));
    let terbaik = [code];
    for (const d of deps) {
      const r = rantai(d, jejak);
      if (r.length + 1 > terbaik.length) terbaik = [...r, code];
    }
    jejak.delete(code);
    memo.set(code, terbaik);
    return terbaik;
  };

  let jalur = [];
  for (const t of tasks) {
    const r = rantai(t.code);
    if (r.length > jalur.length) jalur = r;
  }
  return jalur;
}

/**
 * Berapa task yang tertahan (transitif) oleh tiap task.
 *
 * Menjawab pertanyaan yang paling berguna sehari-hari: "kalau aku cuma sempat
 * mengerjakan satu hal, mana yang paling membuka jalan". Jumlah task per fitur
 * tidak menjawabnya.
 */
export function blockingWeight(tasks = []) {
  const anak = new Map();
  for (const t of tasks) {
    for (const d of t.deps || []) {
      if (!anak.has(d)) anak.set(d, []);
      anak.get(d).push(t.code);
    }
  }

  const bobot = new Map();
  for (const t of tasks) {
    const terlihat = new Set();
    const antre = [...(anak.get(t.code) || [])];
    while (antre.length) {
      const c = antre.pop();
      if (terlihat.has(c)) continue;
      terlihat.add(c);
      for (const n of anak.get(c) || []) antre.push(n);
    }
    bobot.set(t.code, terlihat.size);
  }
  return bobot;
}

/**
 * Sisi dependensi yang melompati batas fitur.
 *
 * Sisi inilah yang benar-benar menentukan urutan proyek, dan justru sisi ini yang
 * tidak pernah digambar pohon kepemilikan — karena di pohon itu, dua fitur tidak
 * punya garis di antara mereka sama sekali.
 */
export function crossFeatureEdges(tasks = []) {
  const byCode = new Map(tasks.map((t) => [t.code, t]));
  const out = [];
  for (const t of tasks) {
    for (const d of t.deps || []) {
      const dari = byCode.get(d);
      if (!dari) continue;
      if ((dari.featureId || null) !== (t.featureId || null)) out.push({ dari: d, ke: t.code });
    }
  }
  return out;
}

/**
 * Tonggak per fitur, TANPA tanggal.
 *
 * `mulai` dan `selesai` dinyatakan dalam nomor gelombang (mulai dari 1), bukan hari.
 * `tertahanOleh` menyebut fitur LAIN yang harus jalan lebih dulu — kalimat yang
 * selama ini hilang dari peta: "Laporan Bulanan tidak bisa dimulai sebelum Janji
 * Temu selesai" adalah hal paling berguna yang bisa dikatakan sebuah roadmap.
 */
export function featureMilestones({ features = [], tasks = [] } = {}) {
  const { level } = executionLayers(tasks);
  const byCode = new Map(tasks.map((t) => [t.code, t]));
  const namaFitur = new Map(features.map((f) => [f.id, f.title]));

  return features.map((f) => {
    const milik = tasks.filter((t) => t.featureId === f.id);
    const lv = milik.map((t) => level.get(t.code) ?? 0);

    const tertahan = new Set();
    for (const t of milik) {
      for (const d of t.deps || []) {
        const dt = byCode.get(d);
        if (dt && dt.featureId && dt.featureId !== f.id) {
          tertahan.add(namaFitur.get(dt.featureId) || dt.featureId);
        }
      }
    }

    return {
      featureId: f.id,
      title: f.title,
      priority: f.priority,
      total: milik.length,
      done: milik.filter((t) => t.status === 'done').length,
      mulai: milik.length ? Math.min(...lv) + 1 : null,
      selesai: milik.length ? Math.max(...lv) + 1 : null,
      tertahanOleh: [...tertahan]
    };
  });
}

/**
 * Ringkasan lengkap untuk layar maupun dokumen.
 *
 * Satu perhitungan dipakai kedua pembaca, supaya gambar di layar dan berkas di
 * dalam .zip tidak pernah bisa menyebut urutan yang berbeda.
 */
export function buildRoadmap({ features = [], tasks = [] } = {}) {
  const { level, waves } = executionLayers(tasks);
  const status = new Map(tasks.map((t) => [t.code, t.status]));

  return {
    level,
    waves,
    jalurKritis: criticalPath(tasks),
    bobot: blockingWeight(tasks),
    lintasFitur: crossFeatureEdges(tasks),
    tonggak: featureMilestones({ features, tasks }),
    siap: tasks.filter((t) => t.status === 'todo' && (t.deps || []).every((d) => status.get(d) === 'done')),
    // Task yang belum boleh dikerjakan, beserta apa yang ditunggunya. Ini yang
    // membuat "belum dikerjakan" dan "belum BOLEH dikerjakan" bisa dibedakan.
    tertahan: tasks
      .filter((t) => t.status === 'todo')
      .map((t) => ({ code: t.code, menunggu: (t.deps || []).filter((d) => status.get(d) !== 'done') }))
      .filter((x) => x.menunggu.length)
  };
}

/**
 * Bentuk yang aman dikirim ke browser.
 *
 * buildRoadmap() mengembalikan Map, dan Map hilang tanpa suara begitu melewati
 * JSON.stringify — jadi layar akan menerima objek kosong tanpa satu pun error.
 * Berkas ini yang meratakannya jadi bentuk biasa.
 */
export function roadmapRingkas({ features = [], tasks = [] } = {}) {
  const r = buildRoadmap({ features, tasks });
  return {
    gelombang: r.waves.map((w) => w.map((t) => t.code)),
    level: Object.fromEntries(r.level),
    bobot: Object.fromEntries(r.bobot),
    jalurKritis: r.jalurKritis,
    lintasFitur: r.lintasFitur,
    tonggak: r.tonggak,
    siap: r.siap.map((t) => t.code)
  };
}

/**
 * docs/09-roadmap.md — disusun KODE dari basis data.
 *
 * Alasannya sama persis dengan breakdown.js: sub-fitur dulu dibayar panggilan model
 * lalu cuma jadi gambar di layar dan hilang. Roadmap lebih buruk lagi — ia tidak
 * pernah ikut ke .zip sama sekali, jadi coding agent yang menerima arsipnya tidak
 * punya satu pun cara mengetahui urutan pengerjaan selain menyusunnya sendiri dari
 * nol, setiap kali, di setiap sesi.
 */
export function buildRoadmapDoc({ plan = {}, features = [], tasks = [] } = {}) {
  const r = buildRoadmap({ features, tasks });

  const b = ['# Roadmap eksekusi', ''];
  b.push('<!-- Disusun otomatis dari basis data Rancang. JANGAN disunting tangan:');
  b.push('     isinya ditulis ulang setiap kali task, dependensi, atau fitur berubah. -->');
  b.push('');

  if (!tasks.length) {
    b.push('Belum ada task, jadi belum ada urutan yang bisa dihitung.');
    b.push('');
    return b.join('\n');
  }

  b.push(
    `${tasks.length} task tersusun dalam **${r.waves.length} gelombang**. Gelombang adalah ` +
      'urutan, bukan satuan waktu: seluruh task di satu gelombang boleh dikerjakan paralel, ' +
      'dan gelombang berikutnya tidak bisa dimulai sebelum dependensinya selesai.'
  );
  b.push('');

  b.push('## Siap dikerjakan sekarang', '');
  b.push(
    r.siap.length
      ? r.siap.map((t) => `- \`${t.code}\` ${t.title}`).join('\n')
      : '_Tidak ada. Semua task yang tersisa sedang menunggu task lain._'
  );
  b.push('');

  b.push('## Gelombang', '');
  for (const [i, w] of r.waves.entries()) {
    b.push(`### Gelombang ${i + 1} — ${w.length} task`);
    for (const t of w) {
      const n = r.bobot.get(t.code) || 0;
      const tanda = t.status === 'done' ? '~~' : '';
      b.push(`- ${tanda}\`${t.code}\` ${t.title}${tanda}${n ? ` _(membuka ${n} task)_` : ''}`);
    }
    b.push('');
  }

  b.push('## Jalur kritis', '');
  b.push(
    `Rantai terpanjang, ${r.jalurKritis.length} task. Memperpendek rantai ini memperpendek ` +
      'seluruh proyek; mempercepat task di luarnya tidak.'
  );
  b.push('');
  b.push(r.jalurKritis.map((c) => `\`${c}\``).join(' → '));
  b.push('');

  if (r.tonggak.length) {
    b.push('## Kapan tiap fitur jadi utuh', '');
    b.push('| Fitur | Prioritas | Task | Mulai gelombang | Utuh setelah gelombang | Menunggu fitur |');
    b.push('|---|---|---|---|---|---|');
    for (const m of r.tonggak) {
      b.push(
        `| ${m.title} | ${m.priority || '—'} | ${m.done}/${m.total} | ${m.mulai ?? '—'} | ` +
          `${m.selesai ?? '—'} | ${m.tertahanOleh.join(', ') || '—'} |`
      );
    }
    b.push('');
  }

  if (r.lintasFitur.length) {
    b.push('## Dependensi lintas fitur', '');
    b.push(
      `${r.lintasFitur.length} sisi. Ini yang menentukan urutan antar fitur, dan yang paling ` +
        'sering terlewat waktu fitur dikerjakan satu per satu.'
    );
    b.push('');
    for (const e of r.lintasFitur) b.push(`- \`${e.ke}\` menunggu \`${e.dari}\``);
    b.push('');
  }

  return b.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
