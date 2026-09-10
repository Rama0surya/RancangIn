// Penjaga graf dependensi antar task.
//
// Sengaja bebas database dan jaringan supaya bisa diuji langsung di selftest.mjs,
// alasan yang sama seperti llm/chain.js: kesalahan di sini menentukan urutan seluruh
// implementasi, jadi ia pantas diuji sendiri.
//
// Kenapa ada: dependensi ditulis model sebagai prosa lalu diambil dengan regex, dan
// tidak ada satu pun pemeriksaan sesudahnya. Pada uji nyata keluarannya kebetulan
// bersih — 50 task, nol rujukan menggantung, nol dependensi maju. Ini asuransi murah
// untuk keluaran yang tidak sebersih itu, bukan tambalan untuk kerusakan yang teramati.

/**
 * Rapikan daftar task hasil parse.
 *
 * Mengembalikan { tasks, warnings }:
 *   - rujukan ke task yang tidak ada dibuang,
 *   - dependensi ke diri sendiri dibuang,
 *   - siklus diputus di sisi termuda,
 *   - urutan ditulis ulang secara topologis, sehingga dependensi SELALU lebih dulu.
 *
 * Task yang masuk tidak dimutasi; yang keluar salinan baru.
 */
export function normalizeGraph(items) {
  const tasks = (items || []).filter((t) => t && t.code);
  const ada = new Set(tasks.map((t) => t.code));
  const urutanAsli = new Map(tasks.map((t, i) => [t.code, i]));
  const warnings = [];

  // 1. Buang rujukan yang tidak mungkin dipenuhi.
  const deps = new Map();
  for (const t of tasks) {
    const bersih = [];
    for (const d of t.deps || []) {
      if (d === t.code) {
        warnings.push(`${t.code} bergantung pada dirinya sendiri — dibuang.`);
        continue;
      }
      if (!ada.has(d)) {
        warnings.push(`${t.code} bergantung pada ${d} yang tidak ada — dibuang.`);
        continue;
      }
      if (!bersih.includes(d)) bersih.push(d);
    }
    deps.set(t.code, bersih);
  }

  // 2. Putus siklus. Ditelusuri mengikuti urutan dokumen supaya hasilnya stabil:
  //    sisi yang menunjuk balik ke task yang sedang dikunjungi adalah yang dibuang.
  const WARNA = new Map(); // 0 belum, 1 sedang dikunjungi, 2 selesai
  const telusuri = (kode) => {
    WARNA.set(kode, 1);
    for (const d of [...deps.get(kode)]) {
      const w = WARNA.get(d) || 0;
      if (w === 1) {
        warnings.push(`Siklus dependensi ${kode} → ${d} diputus.`);
        deps.set(kode, deps.get(kode).filter((x) => x !== d));
      } else if (w === 0) {
        telusuri(d);
      }
    }
    WARNA.set(kode, 2);
  };
  for (const t of tasks) if (!WARNA.get(t.code)) telusuri(t.code);

  // 3. Urutkan topologis. Di antara task yang sama-sama siap, yang lebih dulu di
  //    dokumen menang — supaya urutan yang sudah dipikirkan model tetap terasa.
  const sisaDeps = new Map([...deps].map(([k, v]) => [k, new Set(v)]));
  const keluar = [];
  const siap = tasks.filter((t) => sisaDeps.get(t.code).size === 0).map((t) => t.code);

  while (siap.length) {
    siap.sort((a, b) => urutanAsli.get(a) - urutanAsli.get(b));
    const kode = siap.shift();
    keluar.push(kode);
    for (const [lain, set] of sisaDeps) {
      if (set.delete(kode) && set.size === 0 && !keluar.includes(lain) && !siap.includes(lain)) {
        siap.push(lain);
      }
    }
  }

  // Kalau masih ada yang tersisa, siklusnya belum sepenuhnya terputus — jangan
  // membuang task-nya, cukup taruh di belakang apa adanya.
  for (const t of tasks) if (!keluar.includes(t.code)) keluar.push(t.code);

  const byCode = new Map(tasks.map((t) => [t.code, t]));
  return {
    tasks: keluar.map((kode) => ({ ...byCode.get(kode), deps: deps.get(kode) })),
    warnings
  };
}

/** Task pertama yang siap dikerjakan: masih todo dan semua dependensinya selesai. */
export function readyTasks(tasks) {
  const status = new Map((tasks || []).map((t) => [t.code, t.status]));
  return (tasks || []).filter(
    (t) => t.status === 'todo' && (t.deps || []).every((d) => status.get(d) === 'done')
  );
}
