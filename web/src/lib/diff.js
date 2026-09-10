// Pembanding dua versi dokumen, per baris.
//
// Ditulis sendiri, bukan memakai pustaka: satu-satunya pemakaiannya adalah
// membandingkan dua berkas markdown berukuran puluhan kilobita, dan menambah
// dependensi npm untuk itu tidak sebanding. Berkas ini juga bebas DOM dan bebas
// React supaya scripts/selftest.mjs bisa mengujinya langsung — alasan yang sama
// seperti llm/chain.js dan lib/net.js.

/**
 * Batas ukuran daerah yang dibandingkan baris-per-baris.
 *
 * Pembandingan tepat memakai matriks LCS berukuran n×m. Pada 1200×1200 itu sekitar
 * 5,8 MB dan masih seketika; di atas itu ia mulai membekukan tab peramban. Dokumen
 * sebesar itu tidak pernah muncul di sini — PRD terpanjang yang terukur sekitar 600
 * baris — jadi ambang ini adalah pengaman untuk hal yang tidak terduga, dan
 * melewatinya menghasilkan diff kasar, bukan halaman yang menggantung.
 */
const BATAS_TEPAT = 1200;

// Teks yang benar-benar kosong adalah NOL baris, bukan satu baris kosong.
// String.split mengembalikan [''] untuk '', dan tanpa penjagaan ini dokumen
// yang dibuat dari nol dilaporkan sebagai "1 baris dihapus" — padahal tidak
// pernah ada apa pun untuk dihapus. Berkas berisi baris kosong sungguhan tetap
// terhitung, karena isinya bukan string kosong.
const pecah = (s) => {
  const t = String(s ?? '');
  return t === '' ? [] : t.split(/\r?\n/);
};

/**
 * Bandingkan dua teks per baris.
 *
 * @returns {{rows: Array<{type:'same'|'add'|'del', text:string, aNo:number|null, bNo:number|null}>,
 *            added:number, removed:number, exact:boolean}}
 *   `exact` false berarti daerahnya terlalu besar sehingga dibandingkan kasar —
 *   perbedaannya benar, tapi tidak dipetakan baris per baris.
 */
export function diffLines(lama, baru) {
  const a = pecah(lama);
  const b = pecah(baru);

  // Awalan dan akhiran yang sama dipotong lebih dulu. Suntingan nyata hampir selalu
  // menyentuh sebagian kecil dokumen, jadi langkah ini biasanya menyusutkan daerah
  // yang perlu dibandingkan dari ratusan baris jadi belasan.
  let awal = 0;
  while (awal < a.length && awal < b.length && a[awal] === b[awal]) awal++;

  let akhir = 0;
  while (
    akhir < a.length - awal &&
    akhir < b.length - awal &&
    a[a.length - 1 - akhir] === b[b.length - 1 - akhir]
  ) {
    akhir++;
  }

  const tengahA = a.slice(awal, a.length - akhir);
  const tengahB = b.slice(awal, b.length - akhir);

  const rows = [];
  for (let i = 0; i < awal; i++) rows.push({ type: 'same', text: a[i], aNo: i + 1, bNo: i + 1 });

  let exact = true;
  if (tengahA.length > BATAS_TEPAT || tengahB.length > BATAS_TEPAT) {
    exact = false;
    tengahA.forEach((t, i) => rows.push({ type: 'del', text: t, aNo: awal + i + 1, bNo: null }));
    tengahB.forEach((t, i) => rows.push({ type: 'add', text: t, aNo: null, bNo: awal + i + 1 }));
  } else {
    for (const r of lcsRows(tengahA, tengahB, awal)) rows.push(r);
  }

  for (let i = 0; i < akhir; i++) {
    const ai = a.length - akhir + i;
    const bi = b.length - akhir + i;
    rows.push({ type: 'same', text: a[ai], aNo: ai + 1, bNo: bi + 1 });
  }

  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.type === 'add') added++;
    else if (r.type === 'del') removed++;
  }

  return { rows, added, removed, exact };
}

/** Suburutan terpanjang yang sama, lalu dibaca balik jadi deretan baris. */
function lcsRows(a, b, offset) {
  const n = a.length;
  const m = b.length;

  // (n+1) * (m+1) sel. Int32Array dipakai supaya tidak ada array bersarang.
  const dp = new Int32Array((n + 1) * (m + 1));
  const at = (i, j) => i * (m + 1) + j;

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[at(i, j)] =
        a[i] === b[j] ? dp[at(i + 1, j + 1)] + 1 : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
    }
  }

  const rows = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: 'same', text: a[i], aNo: offset + i + 1, bNo: offset + j + 1 });
      i++;
      j++;
    } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) {
      rows.push({ type: 'del', text: a[i], aNo: offset + i + 1, bNo: null });
      i++;
    } else {
      rows.push({ type: 'add', text: b[j], aNo: null, bNo: offset + j + 1 });
      j++;
    }
  }
  while (i < n) rows.push({ type: 'del', text: a[i], aNo: offset + ++i, bNo: null });
  while (j < m) rows.push({ type: 'add', text: b[j], aNo: null, bNo: offset + ++j });

  return rows;
}

/**
 * Ciutkan blok baris yang sama panjang jadi satu penanda "…".
 *
 * Tanpa ini, satu kalimat yang berubah di tengah PRD 600 baris terkubur di antara
 * 599 baris identik dan diff-nya tidak menjawab apa pun.
 */
export function ringkas(rows, konteks = 3) {
  const keluar = [];
  let i = 0;

  while (i < rows.length) {
    if (rows[i].type !== 'same') {
      keluar.push(rows[i++]);
      continue;
    }

    let j = i;
    while (j < rows.length && rows[j].type === 'same') j++;
    const panjang = j - i;

    // Blok pendek dibiarkan utuh; memotongnya justru menambah derau.
    if (panjang <= konteks * 2 + 1) {
      for (let k = i; k < j; k++) keluar.push(rows[k]);
    } else {
      // Konteks di awal blok hanya berguna kalau ada perubahan SEBELUMNYA.
      if (keluar.length) for (let k = i; k < i + konteks; k++) keluar.push(rows[k]);
      keluar.push({ type: 'skip', count: panjang - (keluar.length ? konteks : 0) - (j < rows.length ? konteks : 0) });
      if (j < rows.length) for (let k = j - konteks; k < j; k++) keluar.push(rows[k]);
    }
    i = j;
  }

  return keluar;
}
