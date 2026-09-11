#!/usr/bin/env node
// Memeriksa aturan rute terhadap server yang sedang hidup: siapa boleh melihat
// apa, dan preferensi model mana yang menang atas mana.
//
// Berbeda dari selftest.mjs (logika murni) dan smoke.mjs (satu alur panjang dari
// ide sampai task, membakar kredit model), berkas ini hanya menyentuh rute yang
// TIDAK memanggil model — jadi murah, cepat, dan aman dijalankan sesering apa pun.
//
//   npm run check:api
//   BASE_URL=http://127.0.0.1:8710 npm run check:api
//
// Sebagian pemeriksaan butuh akun admin. Isi RANCANG_ADMIN_EMAIL dan
// RANCANG_ADMIN_PASSWORD kalau server sudah punya akun; kalau servernya baru,
// akun pertama yang didaftarkan skrip ini otomatis jadi admin.

const BASE = (process.env.BASE_URL || process.argv[2] || 'http://127.0.0.1:8710').replace(/\/+$/, '');
const H = { 'content-type': 'application/json', 'x-rancang-client': 'api-check' };

let pass = 0;
let fail = 0;
let skip = 0;

const ok = (m) => {
  pass++;
  console.log(`  \x1b[32mok\x1b[0m    ${m}`);
};
const bad = (m) => {
  fail++;
  console.log(`  \x1b[31mGAGAL\x1b[0m ${m}`);
};
const skipped = (m) => {
  skip++;
  console.log(`  \x1b[33m—\x1b[0m     ${m}`);
};
const head = (m) => console.log(`\n\x1b[1m${m}\x1b[0m`);

/** true meloloskan; selain itu dianggap keterangan kegagalan. */
const check = (name, cond, detail = '') => (cond === true ? ok(name) : bad(`${name} — ${cond === false ? detail : cond}`));

/** Satu sesi = satu wadah cookie sendiri, supaya peran tidak saling tercampur. */
function session() {
  let cookie = '';
  return async function call(method, path, body) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...H, ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    for (const c of res.headers.getSetCookie?.() || []) {
      if (c.startsWith('rancang_session=')) cookie = c.split(';')[0];
    }
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = { raw };
    }
    return { status: res.status, data };
  };
}

/**
 * Pastikan sebuah sesi benar-benar masuk.
 *
 * Tanpa ini, pendaftaran yang gagal — mis. kena pembatas laju setelah banyak akun
 * uji — menghasilkan sesi anonim, dan pemeriksaan "orang lain tidak boleh" lolos
 * hanya karena 401. Lolos yang begitu lebih buruk daripada gagal: ia menyembunyikan
 * fakta bahwa aturannya tidak pernah benar-benar diuji.
 */
async function sesiHidup(call) {
  const me = await call('GET', '/api/auth/me');
  return me.status === 200 && Boolean(me.data?.user?.id);
}

const anon = session();
const biasa = session();
const admin = session();

const PW = 'kata-sandi-uji-yang-panjang';
const stamp = Date.now();

/* ------------------------------------------------------------ persiapan */

const hidup = await anon('GET', '/api/health').catch(() => null);
if (!hidup || !hidup.data) {
  console.error(`\nServer tidak menjawab di ${BASE}. Jalankan servernya dulu.\n`);
  process.exit(1);
}

const daftar = await biasa('POST', '/api/auth/signup', {
  email: `apicheck-${stamp}@uji.test`,
  password: PW,
  name: 'Pemeriksa',
  invite: process.env.SIGNUP_INVITE_CODE || undefined
});
if (daftar.status !== 201 && daftar.status !== 200) {
  console.error(`\nTidak bisa membuat akun uji: ${JSON.stringify(daftar.data)}`);
  console.error('Nyalakan ALLOW_SIGNUP atau isi SIGNUP_INVITE_CODE.\n');
  process.exit(1);
}
const peranBiasa = daftar.data?.user?.role;

// Akun admin: dari environment, atau akun barusan kalau ia kebetulan yang pertama.
let adaAdmin = false;
if (process.env.RANCANG_ADMIN_EMAIL && process.env.RANCANG_ADMIN_PASSWORD) {
  const masuk = await admin('POST', '/api/auth/login', {
    email: process.env.RANCANG_ADMIN_EMAIL,
    password: process.env.RANCANG_ADMIN_PASSWORD
  });
  adaAdmin = masuk.status === 200 && masuk.data?.user?.role === 'admin';
  if (!adaAdmin) console.log(`  (RANCANG_ADMIN_* tidak bisa dipakai: ${JSON.stringify(masuk.data)})`);
} else if (peranBiasa === 'admin') {
  await admin('POST', '/api/auth/login', { email: `apicheck-${stamp}@uji.test`, password: PW });
  adaAdmin = true;
}

/* ------------------------------------------------- endpoint yang terbuka */

head('apa yang terlihat tanpa masuk');

const h = await anon('GET', '/api/health');
check('/api/health menjawab', h.status === 200 || h.status === 503, `status ${h.status}`);
check('kesimpulannya tetap terbaca', typeof h.data?.ok === 'boolean', JSON.stringify(h.data));

// Rincian ini menyebut alamat gateway model dan path basis data. Dulu terbuka
// untuk siapa pun yang membuka domainnya.
check('alamat gateway model tidak dibocorkan', h.data?.llm === undefined, JSON.stringify(h.data?.llm));
check('path basis data tidak dibocorkan', h.data?.db === undefined, JSON.stringify(h.data?.db));
check('daftar masalah konfigurasi tidak dibocorkan', h.data?.problems === undefined);

const st = await anon('GET', '/api/stats');
check('/api/stats menolak anonim', st.status === 401, `status ${st.status}`);

const cfg = await anon('GET', '/api/config');
check('/api/config yang tidak terpakai sudah hilang', cfg.status === 404, `status ${cfg.status}`);

// Halaman masuk butuh ini sebelum ada sesi, jadi ia memang harus terbuka.
const authCfg = await anon('GET', '/api/auth/config');
check('/api/auth/config tetap terbuka untuk halaman masuk', authCfg.status === 200, `status ${authCfg.status}`);
check('dan tidak ikut menyebut model', authCfg.data?.tiers === undefined);

const m = await anon('GET', '/api/models');
check('katalog model menolak anonim', m.status === 401, `status ${m.status}`);

head('setelah masuk');

const h2 = await biasa('GET', '/api/health');
// Yang sudah masuk berhak tahu apakah modelnya siap. Yang TIDAK ia butuhkan adalah
// bentuk infrastrukturnya: alamat gateway (sebuah alamat Tailscale internal) dan path
// basis data. Keduanya kini khusus admin, sejalan dengan pesan error yang juga sudah
// berhenti menyebutnya.
check('kesiapan model terbuka untuk yang sudah masuk', typeof h2.data?.llm?.tierReady === 'object', JSON.stringify(h2.data));

// Pada database yang benar-benar baru, akun pertama yang didaftarkan skrip ini
// otomatis jadi admin — jadi pemeriksaan kebocoran hanya bermakna kalau akun
// "biasa" memang bukan admin.
if (peranBiasa === 'admin') {
  skipped('kebocoran infrastruktur — akun uji ini kebetulan admin (database baru)');
  check('admin justru harus melihat alamat gateway', Boolean(h2.data?.llm?.gateway), JSON.stringify(h2.data?.llm));
} else {
  check('alamat gateway tidak dibocorkan ke non-admin', h2.data?.llm?.gateway === undefined, JSON.stringify(h2.data?.llm));
  check('path basis data tidak dibocorkan ke non-admin', h2.data?.db?.path === undefined, JSON.stringify(h2.data?.db));
}

const st2 = await biasa('GET', '/api/stats');
check('/api/stats terbaca', typeof st2.data?.plans === 'number', JSON.stringify(st2.data));

/* ------------------------------------------------------------- katalog */

head('katalog model dan asal-usul pilihan');

const cat = await biasa('GET', '/api/models');
check('katalog terbaca', cat.status === 200, JSON.stringify(cat.data).slice(0, 160));
check('tiga tier dilaporkan', Object.keys(cat.data?.tiers || {}).join(',') === 'reasoning,draft,fast');
check(
  'tiap tier menyebut dipakai untuk apa',
  Object.values(cat.data?.tiers || {}).every((t) => t.use && t.use.length > 10)
);
check(
  'model punya penanda kesehatan',
  (cat.data?.models || []).every((x) => 'cooling' in x && 'inCatalog' in x && 'provider' in x)
);

// Penyedia yang kehabisan token akan terisi lagi. Menyembunyikan pilihannya
// hanya membuat orang mengira modelnya lenyap.
const mati = (cat.data?.models || []).filter((x) => /^(openai|ds|gc)\//.test(x.model));
check('provider yang sedang mati tetap terdaftar', mati.length > 0, `dapat ${mati.length}`);

/* -------------------------------------------------------- setelan global */

head('setelan model global (khusus admin)');

const tolak = await biasa('PUT', '/api/settings/models', { models: { draft: 'kr/claude-haiku-4.5' } });
check('pengguna biasa ditolak', tolak.status === 401 || tolak.status === 403, `status ${tolak.status}`);

let globalSemula = null;
if (!adaAdmin) {
  skipped('sisa pemeriksaan admin dilewati — isi RANCANG_ADMIN_EMAIL dan RANCANG_ADMIN_PASSWORD');
} else {
  globalSemula = (await admin('GET', '/api/models')).data?.tiers || {};

  const sampah = await admin('PUT', '/api/settings/models', { models: { draft: 'model tidak valid' } });
  check('nama model bespasi ditolak', sampah.status === 400, `status ${sampah.status}`);

  const pilihan = (cat.data?.models || []).map((x) => x.model).find((x) => x.startsWith('kr/')) || 'kr/claude-haiku-4.5';

  const simpan = await admin('PUT', '/api/settings/models', { models: { draft: pilihan } });
  check('admin bisa menyimpan', simpan.status === 200, JSON.stringify(simpan.data).slice(0, 160));

  const sesudah = (await admin('GET', '/api/models')).data?.tiers?.draft;
  check('setelan terbaca kembali', sesudah?.global === pilihan, JSON.stringify(sesudah));
  check('rantai efektif dipimpin model pilihan', sesudah?.effective === pilihan);
  check('pilihan tidak terduplikasi di rantai', new Set(sesudah?.chain).size === (sesudah?.chain || []).length);
  // Menyimpan satu tier tidak boleh menghapus dua tier lainnya. Sebelum setelan
  // model punya nilai bawaan, wart ini tidak kelihatan karena semuanya memang null.
  check(
    'menyimpan satu tier tidak menghapus tier lain',
    (await admin('GET', '/api/models')).data?.tiers?.fast?.global === (globalSemula.fast?.global ?? null),
    `fast sekarang ${(await admin('GET', '/api/models')).data?.tiers?.fast?.global}`
  );

  // Tapi null yang DISEBUT eksplisit tetap harus membersihkan.
  await admin('PUT', '/api/settings/models', { models: { fast: null } });
  check('null eksplisit tetap mengosongkan tier', (await admin('GET', '/api/models')).data?.tiers?.fast?.global === null);
  await admin('PUT', '/api/settings/models', { models: { fast: globalSemula.fast?.global ?? null } });

  /* ------------------------------------------------------------- strict */

  // Inti perubahannya: model yang dipilih admin adalah SATU-SATUNYA yang dicoba.
  // Dulu ia hanya ditaruh di depan rantai, sehingga kegagalannya ditambal model
  // lain diam-diam — dan pemakai mendapat keluaran dari model yang tidak ia pilih.

  check('strict: rantai efektif hanya berisi model pilihan', (sesudah?.chain || []).length === 1, JSON.stringify(sesudah?.chain));
  check('strict aktif secara bawaan', (await admin('GET', '/api/models')).data?.strict === true);

  const tolakSaklar = await biasa('PUT', '/api/settings/fallback', { allowFallback: true });
  check('saklar darurat ditolak untuk pengguna biasa', tolakSaklar.status === 401 || tolakSaklar.status === 403, `status ${tolakSaklar.status}`);

  const saklarSampah = await admin('PUT', '/api/settings/fallback', { allowFallback: 'iya' });
  check('nilai saklar non-boolean ditolak', saklarSampah.status === 400, `status ${saklarSampah.status}`);

  await admin('PUT', '/api/settings/fallback', { allowFallback: true });
  const darurat = (await admin('GET', '/api/models')).data?.tiers?.draft;
  check('saklar darurat mengembalikan cadangan .env', (darurat?.chain || []).length > 1, JSON.stringify(darurat?.chain));
  check('model pilihan tetap memimpin saat darurat', darurat?.effective === pilihan);

  await admin('PUT', '/api/settings/fallback', { allowFallback: false });
  const kembaliStrict = (await admin('GET', '/api/models')).data?.tiers?.draft;
  check('saklar dimatikan kembali ke tunggal', (kembaliStrict?.chain || []).length === 1, JSON.stringify(kembaliStrict?.chain));
}

/* --------------------------------------------------------- timpaan plan */

head('timpaan model per plan');

const buat = await biasa('POST', '/api/plans', {
  name: `Pemeriksaan rute ${stamp}`,
  idea: 'Aplikasi kecil untuk memeriksa aturan rute. Tidak pernah dijalankan tahapnya.',
  interviewMode: 'esai'
});
check('plan dibuat', buat.status === 201, JSON.stringify(buat.data).slice(0, 160));
const planId = buat.data?.plan?.id;
check('plan baru tanpa timpaan', JSON.stringify(buat.data?.plan?.modelOverrides) === '{}');

if (planId) {
  const target = (cat.data?.models || []).map((x) => x.model).find((x) => x.startsWith('gemini/')) || 'gemini/gemini-3.8-flash';

  const timpa = await biasa('PATCH', `/api/plans/${planId}`, { modelOverrides: { draft: target } });
  check('timpaan tersimpan', timpa.data?.plan?.modelOverrides?.draft === target);

  const lihat = await biasa('GET', `/api/models?planId=${planId}`);
  check('timpaan plan menang', lihat.data?.tiers?.draft?.effective === target, JSON.stringify(lihat.data?.tiers?.draft));

  const buruk = await biasa('PATCH', `/api/plans/${planId}`, { modelOverrides: { draft: 'a b c' } });
  check('timpaan tidak valid ditolak', buruk.status === 400, `status ${buruk.status}`);

  const hapus = await biasa('PATCH', `/api/plans/${planId}`, { modelOverrides: { draft: null } });
  check('timpaan bisa dikosongkan', !hapus.data?.plan?.modelOverrides?.draft);

  /* ------------------------------------------------ eksekusi tahap lepas */

  // Hanya jalur yang TIDAK memanggil model. Menjalankan tahap sungguhan membakar
  // kredit, dan berkas ini sengaja tetap murah supaya bisa dijalankan sesering apa pun.

  const tahapNgawur = await biasa('POST', `/api/plans/${planId}/run`, { stage: 'tidak-ada' });
  check('tahap tak dikenal ditolak saat dinyalakan', tahapNgawur.status === 400, `status ${tahapNgawur.status}`);

  const alirNgawur = await biasa('GET', `/api/plans/${planId}/run-stream?stage=tidak-ada`);
  check('tahap tak dikenal ditolak saat diintip', alirNgawur.status === 400, `status ${alirNgawur.status}`);

  const stopKosong = await biasa('POST', `/api/plans/${planId}/stop`, { stage: 'brief' });
  check('menghentikan tahap yang tidak jalan tetap aman', stopKosong.status === 200, `status ${stopKosong.status}`);
  check('tidak ada job yang dilaporkan', stopKosong.data?.job === null, JSON.stringify(stopKosong.data));

  const lihatPlan = await biasa('GET', `/api/plans/${planId}`);
  check('plan melaporkan tahap berjalan', 'running' in (lihatPlan.data || {}), JSON.stringify(Object.keys(lihatPlan.data || {})));
  check('plan diam tidak punya tahap berjalan', lihatPlan.data?.running === null);

  // Tahap desain UI/UX ikut terdaftar dan tidak menghalangi Audit.
  const meta = lihatPlan.data?.stageMeta || [];
  const desain = meta.find((m) => m.id === 'design');
  check('tahap desain terdaftar', Boolean(desain), `dapat ${meta.length} tahap`);
  check('tahap desain menulis berkasnya sendiri', desain?.file === 'docs/06-design.md', JSON.stringify(desain));
  check('audit tidak bergantung pada tahap desain', !(meta.find((m) => m.id === 'audit')?.needs || []).includes('design'));

  // Plan orang lain tidak boleh terbaca lewat parameter planId.
  const orangLain = session();
  await orangLain('POST', '/api/auth/signup', {
    email: `apicheck-lain-${stamp}@uji.test`,
    password: PW,
    name: 'Orang lain',
    invite: process.env.SIGNUP_INVITE_CODE || undefined
  });
  if (!(await sesiHidup(orangLain))) {
    skipped('isolasi plan antar-pengguna dilewati — akun uji kedua gagal dibuat (pembatas laju?)');
  } else {
    const curi = await orangLain('GET', `/api/models?planId=${planId}`);
    check('plan milik orang lain tidak terbaca', curi.status === 403 || curi.status === 404, `status ${curi.status}`);
  }

  await biasa('DELETE', `/api/plans/${planId}`);
}

/* ---------------------------------------------------- prinsip workspace */

head('prinsip workspace');

const wsku = await biasa('GET', '/api/workspaces');
const wsId = wsku.data?.workspaces?.[0]?.id;
check('workspace terbaca', Boolean(wsId), JSON.stringify(wsku.data).slice(0, 120));

if (wsId) {
  const ATURAN = 'Selalu pakai TypeScript. Dilarang memakai layanan berbayar.';

  const simpan = await biasa('PATCH', `/api/workspaces/${wsId}`, { principles: ATURAN });
  check('pemilik bisa menyimpan prinsip', simpan.status === 200, JSON.stringify(simpan.data).slice(0, 120));
  check('isinya kembali apa adanya', simpan.data?.workspace?.principles === ATURAN);

  const baca = await biasa('GET', '/api/plans');
  check('prinsip ikut di payload workspace', baca.data?.workspace?.principles === ATURAN, JSON.stringify(baca.data?.workspace));

  // Prinsip mengikat SEMUA plan di workspace, termasuk milik anggota lain — jadi
  // ia bukan preferensi pribadi dan tidak boleh diubah sembarang anggota.
  const orangKetiga = session();
  await orangKetiga('POST', '/api/auth/signup', {
    email: `apicheck-ws-${stamp}@uji.test`,
    password: PW,
    name: 'Bukan pemilik',
    invite: process.env.SIGNUP_INVITE_CODE || undefined
  });
  if (!(await sesiHidup(orangKetiga))) {
    skipped('penjagaan prinsip dari orang luar dilewati — akun uji gagal dibuat (pembatas laju?)');
  } else {
    const tolak = await orangKetiga('PATCH', `/api/workspaces/${wsId}`, { principles: 'diambil alih' });
    check('orang luar tidak bisa mengubah prinsip', tolak.status === 403 || tolak.status === 404, `status ${tolak.status}`);
  }

  const kosong = await biasa('PATCH', `/api/workspaces/${wsId}`, {});
  check('permintaan tanpa isi ditolak', kosong.status === 400, `status ${kosong.status}`);

  const panjang = await biasa('PATCH', `/api/workspaces/${wsId}`, { principles: 'x'.repeat(9000) });
  check('isi kepanjangan dipotong, bukan ditolak', (panjang.data?.workspace?.principles || '').length === 8000,
    `panjang ${(panjang.data?.workspace?.principles || '').length}`);

  await biasa('PATCH', `/api/workspaces/${wsId}`, { principles: '' });
  const bersih = await biasa('GET', '/api/plans');
  check('prinsip bisa dikosongkan lagi', !bersih.data?.workspace?.principles);
}

/* -------------------------------------------------------- riwayat dokumen */

head('riwayat dan pemulihan dokumen');

// Blok ini memakai plan dan pengguna sendiri: plan uji di bagian sebelumnya sudah
// dihapus, dan riwayat dokumen tidak boleh bergantung pada urutan pemeriksaan.
const docPlan = await biasa('POST', '/api/plans', {
  name: `Riwayat dokumen ${stamp}`,
  idea: 'Plan untuk memeriksa riwayat dokumen. Tahapnya tidak pernah dijalankan.',
  interviewMode: 'esai'
});
const docPlanId = docPlan.data?.plan?.id;

const orangLain2 = session();
await orangLain2('POST', '/api/auth/signup', {
  email: `apicheck-doc-${stamp}@uji.test`,
  password: PW,
  name: 'Orang lain',
  invite: process.env.SIGNUP_INVITE_CODE || undefined
});

if (!docPlanId) {
  bad(`plan untuk uji riwayat gagal dibuat — ${JSON.stringify(docPlan.data).slice(0, 120)}`);
} else {
  const planId = docPlanId;
  const DOK = 'docs/00-brief.md';
  const V1 = '# Brief\n\nBaris pertama.\nBaris kedua.';
  const V2 = '# Brief\n\nBaris pertama.\nBaris kedua DIUBAH.\nBaris ketiga baru.';

  await biasa('PUT', `/api/plans/${planId}/doc`, { path: DOK, content: V1 });
  await biasa('PUT', `/api/plans/${planId}/doc`, { path: DOK, content: V2 });

  const daftar = await biasa('GET', `/api/plans/${planId}/doc/versions?path=${encodeURIComponent(DOK)}`);
  check('daftar versi terbaca', daftar.status === 200, JSON.stringify(daftar.data).slice(0, 140));
  const versi = daftar.data?.versions || [];
  check('dua penulisan menghasilkan dua versi', versi.length === 2, `dapat ${versi.length}`);
  check('versi terbaru di urutan pertama', versi[0]?.bytes > versi[1]?.bytes, JSON.stringify(versi.map((v) => v.bytes)));
  check('penyebab perubahan ikut tercatat', versi[0]?.source === 'manual', `dapat ${versi[0]?.source}`);

  // Tanpa penjagaan ini, progress.md yang ditulis ulang tiap status task berubah
  // akan memenuhi riwayat dengan baris yang tidak menunjukkan perubahan apa pun.
  await biasa('PUT', `/api/plans/${planId}/doc`, { path: DOK, content: V2 });
  const lagi = await biasa('GET', `/api/plans/${planId}/doc/versions?path=${encodeURIComponent(DOK)}`);
  check('menulis isi yang sama tidak menambah versi', (lagi.data?.versions || []).length === 2, `dapat ${(lagi.data?.versions || []).length}`);

  const satu = await biasa('GET', `/api/plans/${planId}/doc/versions/${versi[1].id}`);
  check('isi satu versi terbaca utuh', satu.data?.version?.content === V1, JSON.stringify(satu.data?.version?.content));

  const pulih = await biasa('POST', `/api/plans/${planId}/doc/restore`, { versionId: versi[1].id });
  check('pemulihan berhasil', pulih.status === 200, JSON.stringify(pulih.data).slice(0, 140));

  const sekarang = await biasa('GET', `/api/plans/${planId}/doc?path=${encodeURIComponent(DOK)}`);
  check('dokumen benar-benar kembali ke isi lama', sekarang.data?.content === V1, JSON.stringify(sekarang.data?.content));

  // Yang membuat pemulihan aman: keadaan sebelum dipulihkan tetap ada.
  const sesudahPulih = await biasa('GET', `/api/plans/${planId}/doc/versions?path=${encodeURIComponent(DOK)}`);
  const vs = sesudahPulih.data?.versions || [];
  check('pemulihan menambah versi, bukan menghapus', vs.length === 3, `dapat ${vs.length}`);
  check('versi yang ditimpa masih bisa diambil kembali', vs.some((v) => v.bytes === versi[0].bytes));

  const versiBuruk = await biasa('GET', `/api/plans/${planId}/doc/versions?path=../../etc/passwd`);
  check('path di luar daftar izin ditolak', versiBuruk.status === 400, `status ${versiBuruk.status}`);

  if (!(await sesiHidup(orangLain2))) {
    skipped('isolasi riwayat dokumen dilewati — akun uji gagal dibuat (pembatas laju?)');
  } else {
    const curiVersi = await orangLain2('GET', `/api/plans/${planId}/doc/versions?path=${encodeURIComponent(DOK)}`);
    check('riwayat plan orang lain tidak terbaca', curiVersi.status === 403 || curiVersi.status === 404, `status ${curiVersi.status}`);
  }

  await biasa('DELETE', `/api/plans/${planId}`);
}

/* ------------------------------------------- sub-fitur dan indeks task */

head('sub-fitur, dan apakah ia sampai ke .zip');

// Blok ini sengaja tidak memanggil model sama sekali: fitur, sub-fitur, dan task
// dibuat lewat rute manual. Yang diperiksa bukan mutu pecahannya, melainkan apakah
// kaitannya tersimpan DAN benar-benar tertulis ke dokumen yang ikut ke dalam .zip.
// Itu bukan kekhawatiran teoretis: sub-fitur sudah lama dihasilkan model dan
// disimpan rapi di basis data, tapi terukur nol kemunculan di dokumen mana pun.
const subPlan = await biasa('POST', '/api/plans', {
  name: `Sub-fitur ${stamp}`,
  idea: 'Plan untuk memeriksa rute sub-fitur. Tahapnya tidak pernah dijalankan.',
  interviewMode: 'esai'
});
const subPlanId = subPlan.data?.plan?.id;
check('plan untuk uji sub-fitur dibuat', Boolean(subPlanId), JSON.stringify(subPlan.data).slice(0, 120));

if (subPlanId) {
  const baca = async (path) =>
    (await biasa('GET', `/api/plans/${subPlanId}/doc?path=${encodeURIComponent(path)}`)).data?.content || '';
  const bacaJson = async (path) => {
    try {
      return JSON.parse(await baca(path));
    } catch {
      return null;
    }
  };

  const f1 = await biasa('POST', '/api/plan/features/create', {
    planId: subPlanId,
    title: 'Catat pesanan',
    priority: 'MUST'
  });
  const f2 = await biasa('POST', '/api/plan/features/create', {
    planId: subPlanId,
    title: 'Kelola stok',
    priority: 'SHOULD'
  });
  const f1id = f1.data?.feature?.id;
  const f2id = f2.data?.feature?.id;

  const t1 = await biasa('POST', '/api/plan/tasks/create', {
    planId: subPlanId,
    featureId: f1id,
    code: 'T-01',
    title: 'Layar daftar menu',
    files: ['web/menu.jsx'],
    verify: 'npm test',
    acceptance: ['Menu tampil']
  });
  const t1id = t1.data?.task?.id;
  check('task dibuat tanpa memanggil model', Boolean(t1id), JSON.stringify(t1.data).slice(0, 120));

  const s1 = await biasa('POST', '/api/plan/subfeatures/create', {
    featureId: f1id,
    title: 'Pilih item dari menu',
    summary: 'Kasir menambah item ke keranjang.'
  });
  const s1id = s1.data?.subfeature?.id;
  check('sub-fitur bisa dibuat tangan', s1.status === 201 && Boolean(s1id), `status ${s1.status}`);

  const s2 = await biasa('POST', '/api/plan/subfeatures/create', { featureId: f2id, title: 'Sesuaikan stok' });
  const s2id = s2.data?.subfeature?.id;

  const ubah = await biasa('PATCH', `/api/plan/subfeatures/${s1id}`, { title: 'Pilih item dari daftar menu' });
  check(
    'judul sub-fitur bisa diubah',
    ubah.data?.subfeature?.title === 'Pilih item dari daftar menu',
    JSON.stringify(ubah.data).slice(0, 120)
  );

  // Dibandingkan dengan id yang nyata, bukan sekadar "sama dengan s1id": kalau
  // rutenya hilang, s1id ikut undefined dan `undefined === undefined` membuat
  // pemeriksaan ini lolos justru saat fiturnya tidak ada sama sekali.
  const kait = await biasa('POST', `/api/plan/tasks/${t1id}/subfeature`, { subfeatureId: s1id });
  check(
    'task bisa dikaitkan ke sub-fitur',
    typeof s1id === 'string' && kait.data?.task?.subfeatureId === s1id,
    JSON.stringify(kait.data?.task || {}).slice(0, 120)
  );

  // Sub-fitur milik fitur lain menghasilkan peta yang berbohong: task muncul di
  // bawah fitur yang bukan pemiliknya.
  const silang = await biasa('POST', `/api/plan/tasks/${t1id}/subfeature`, { subfeatureId: s2id });
  check(
    'sub-fitur milik fitur lain ditolak',
    typeof s2id === 'string' && (silang.status === 400 || silang.status === 403 || silang.status === 409),
    `status ${silang.status}`
  );

  const rincian = await baca('docs/08-rincian.md');
  check('docs/08-rincian.md menyebut sub-fiturnya', rincian.includes('Pilih item dari daftar menu'), rincian.slice(0, 160));
  check('docs/08-rincian.md menyebut task di bawahnya', rincian.includes('T-01'), rincian.slice(0, 160));

  const indeks = await bacaJson('docs/tasks.json');
  check('docs/tasks.json sah', Boolean(indeks?.tasks), JSON.stringify(indeks || {}).slice(0, 120));
  check(
    'indeks menyebut nama sub-fiturnya, bukan id mentah',
    indeks?.tasks?.[0]?.subfeature === 'Pilih item dari daftar menu',
    JSON.stringify(indeks?.tasks?.[0] || {}).slice(0, 160)
  );

  // Menambah task lewat papan sesudahnya harus ikut tertulis. Kalau tidak, .zip
  // membawa daftar task yang usang — dan yang membacanya adalah coding agent,
  // yang tidak punya cara tahu bahwa isinya sudah ketinggalan.
  await biasa('POST', '/api/plan/tasks/create', {
    planId: subPlanId,
    featureId: f1id,
    code: 'T-02',
    title: 'Hitung total keranjang'
  });
  const susul = await bacaJson('docs/tasks.json');
  check('task yang ditambah kemudian ikut masuk indeks', susul?.tasks?.length === 2, `ada ${susul?.tasks?.length}`);

  const docs = ((await biasa('GET', `/api/plans/${subPlanId}`)).data?.plan?.docs || []).map((d) => d.path);
  check(
    'kedua berkas terdaftar sebagai dokumen plan, jadi ikut ke .zip',
    ['docs/08-rincian.md', 'docs/tasks.json'].every((p) => docs.includes(p)),
    docs.join(', ')
  );

  // --- saran AI untuk satu node ---
  //
  // Hanya jalur penolakannya yang diperiksa di sini, karena yang lain memanggil
  // model sungguhan: pemeriksaan rute harus bisa dijalankan berkali-kali sehari
  // tanpa menagih siapa pun.
  const jenisSalah = await biasa('POST', '/api/plan/roadmap/suggest', {
    planId: subPlanId,
    kind: 'epik',
    id: f1id
  });
  check('saran menolak jenis node yang tidak dikenal', jenisSalah.status === 400, `status ${jenisSalah.status}`);

  const tanpaId = await biasa('POST', '/api/plan/roadmap/suggest', { planId: subPlanId, kind: 'feature' });
  check('saran menolak permintaan tanpa node', tanpaId.status === 400, `status ${tanpaId.status}`);

  const nodeHantu = await biasa('POST', '/api/plan/roadmap/suggest', {
    planId: subPlanId,
    kind: 'task',
    id: 'tidak-ada'
  });
  check('saran menolak node yang tidak ada', nodeHantu.status === 404, `status ${nodeHantu.status}`);

  // Menghapus sub-fitur tidak boleh ikut menghapus pekerjaannya.
  const hapus = await biasa('DELETE', `/api/plan/subfeatures/${s1id}`);
  check('sub-fitur bisa dihapus', hapus.status === 200, `status ${hapus.status}`);
  const sisa = (hapus.data?.tasks || []).find((t) => t.id === t1id);
  check('task-nya selamat, cuma lepas kaitan', Boolean(sisa) && !sisa.subfeatureId, JSON.stringify(sisa || {}).slice(0, 120));

  // Kolom feature_id memakai ON DELETE CASCADE. Sebelum dilepas lebih dulu,
  // menghapus satu fitur ikut melenyapkan seluruh task-nya — terbukti termasuk
  // yang statusnya sudah done, tanpa sepatah peringatan pun.
  await biasa('PATCH', `/api/plan/tasks/${t1id}`, { status: 'done' });
  const buang = await biasa('DELETE', `/api/plan/features/${f1id}`);
  check('fitur bisa dihapus', buang.status === 200, `status ${buang.status}`);

  const setelahnya = (await biasa('GET', `/api/plan/tasks/list?planId=${subPlanId}`)).data?.tasks || [];
  const selamat = setelahnya.find((t) => t.id === t1id);
  check(
    'hapus fitur tidak ikut menghapus task yang sudah selesai',
    Boolean(selamat) && selamat.status === 'done' && !selamat.featureId,
    `tersisa ${setelahnya.length} task: ${JSON.stringify(selamat || null)}`.slice(0, 160)
  );

  const kosongkan = await biasa('PATCH', `/api/plan/tasks/${t1id}`, { title: '  ' });
  check('judul task kosong ditolak, bukan disimpan', kosongkan.status === 400, `status ${kosongkan.status}`);

  const orangLain = session();
  await orangLain('POST', '/api/auth/signup', {
    email: `apicheck-sub-${stamp}@uji.test`,
    password: PW,
    name: 'Orang lain',
    invite: process.env.SIGNUP_INVITE_CODE || undefined
  });
  if (!(await sesiHidup(orangLain))) {
    skipped('penjagaan sub-fitur dari orang luar dilewati — akun uji gagal dibuat (pembatas laju?)');
  } else {
    const intip = await orangLain('POST', '/api/plan/subfeatures/create', { featureId: f1id, title: 'diselundupkan' });
    check('orang luar tidak bisa menambah sub-fitur', intip.status === 403 || intip.status === 404, `status ${intip.status}`);
  }

  await biasa('DELETE', `/api/plans/${subPlanId}`);
}

/* -------------------------------------------- urai ulang fitur dari PRD */

head('urai ulang fitur tanpa membuang pekerjaan');

// "Urai fitur dari PRD" menulis ulang SELURUH baris fitur. Karena tasks.feature_id
// memakai ON DELETE CASCADE, versi lama ikut menghapus seluruh task plan itu —
// satu tombol, dan semua pekerjaan beserta statusnya hilang. Blok ini menjaga
// supaya perbaikannya tidak diam-diam hilang lagi di kemudian hari.
const ulangPlan = await biasa('POST', '/api/plans', {
  name: `Urai ulang ${stamp}`,
  idea: 'Plan untuk memeriksa urai ulang fitur. Tahapnya tidak dijalankan.',
  interviewMode: 'esai'
});
const ulangId = ulangPlan.data?.plan?.id;
check('plan untuk uji urai ulang dibuat', Boolean(ulangId), JSON.stringify(ulangPlan.data).slice(0, 120));

if (ulangId) {
  const PRD = [
    '## Fitur',
    '',
    '### Catat pesanan',
    '',
    '- **Prioritas:** MUST',
    '- **Kemampuan konkret:**',
    '  - Kasir menambah item ke keranjang',
    '',
    '### Kelola stok',
    '',
    '- **Prioritas:** SHOULD',
    '- **Kemampuan konkret:**',
    '  - Kasir menyesuaikan stok bahan',
    ''
  ].join('\n');

  await biasa('PUT', `/api/plans/${ulangId}/doc`, { path: 'docs/02-prd.md', content: PRD });

  const urai1 = await biasa('POST', '/api/plan/features/generate', { planId: ulangId });
  const fitur1 = urai1.data?.features || [];
  check('fitur terurai dari PRD', fitur1.length === 2, `dapat ${fitur1.length}`);

  const fCatat = fitur1.find((f) => f.title === 'Catat pesanan');
  const sub = await biasa('POST', '/api/plan/subfeatures/create', {
    featureId: fCatat?.id,
    title: 'Pilih item dari menu'
  });
  const subId = sub.data?.subfeature?.id;

  const tugas = await biasa('POST', '/api/plan/tasks/create', {
    planId: ulangId,
    featureId: fCatat?.id,
    code: 'T-01',
    title: 'Layar menu'
  });
  const tugasId = tugas.data?.task?.id;
  await biasa('POST', `/api/plan/tasks/${tugasId}/subfeature`, { subfeatureId: subId });
  await biasa('PATCH', `/api/plan/tasks/${tugasId}`, { status: 'done' });

  const urai2 = await biasa('POST', '/api/plan/features/generate', { planId: ulangId });
  check('urai ulang tetap menghasilkan dua fitur', (urai2.data?.features || []).length === 2);

  const sesudah = (await biasa('GET', `/api/plan/tasks/list?planId=${ulangId}`)).data?.tasks || [];
  const hidup = sesudah.find((t) => t.code === 'T-01');
  check('task selamat dari urai ulang', Boolean(hidup), `tersisa ${sesudah.length} task`);
  check('statusnya tidak ikut hilang', hidup?.status === 'done', `status ${hidup?.status}`);

  // Kaitan disambung lewat judul fitur yang sama, bukan lewat id — id-nya memang
  // sudah berganti. Kalau penyambungannya gagal, task tetap hidup tapi jatuh jadi
  // pekerjaan lintas fitur, dan roadmap kehilangan bentuknya.
  const fitur2 = (await biasa('GET', `/api/plan/features/list?planId=${ulangId}`)).data || {};
  const fBaru = (fitur2.features || []).find((f) => f.title === 'Catat pesanan');
  check('task tersambung kembali ke fiturnya', hidup?.featureId === fBaru?.id, `feature ${hidup?.featureId}`);

  const subBaru = (fitur2.subfeatures || []).find((s) => s.title === 'Pilih item dari menu');
  check('sub-fitur ikut selamat', Boolean(subBaru), `ada ${(fitur2.subfeatures || []).length} sub-fitur`);
  check('task tersambung kembali ke sub-fiturnya', hidup?.subfeatureId === subBaru?.id, `sub ${hidup?.subfeatureId}`);

  await biasa('DELETE', `/api/plans/${ulangId}`);
}

/* ------------------------------------------------------------ kembalikan */

if (adaAdmin) {
  const kembali = Object.fromEntries(Object.entries(globalSemula).map(([t, v]) => [t, v.global]));
  await admin('PUT', '/api/settings/models', { models: kembali });
  const cek = (await admin('GET', '/api/models')).data?.tiers?.draft?.global;
  check('setelan global dikembalikan seperti semula', cek === (globalSemula.draft?.global ?? null), `sekarang ${cek}`);
}

console.log(`\n${pass} lolos, ${fail} gagal${skip ? `, ${skip} dilewati` : ''}\n`);
console.log('Catatan: akun uji yang dibuat skrip ini tidak dihapus sendiri — hapus lewat panel Admin kalau mengganggu.\n');
process.exit(fail ? 1 : 0);
