// Health check, statistik langsung, panel admin, dan alur login CLI.

import { CFG } from '../config.js';
import { json, readJson, badRequest, notFound, clientIp } from '../lib/http.js';
import { openSse } from '../lib/sse.js';
import { get, all, run, newId, nowIso } from '../db.js';
import { requireUser, requireAdmin, createCliToken, assertRateLimit } from '../auth.js';
import {
  catalogInfo,
  catalogList,
  tierReport,
  usageSummary,
  refreshCatalog,
  globalPrefs,
  setGlobalPrefs,
  planPrefs,
  effectiveChain,
  normalizePrefs,
  TIERS
} from '../llm/router.js';
import { workspacesOf, planFor } from '../store.js';

const STARTED = Date.now();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // tanpa huruf/angka yang mirip

// Tier bukan sekadar label kecepatan — ia menentukan tahap mana yang ikut berubah
// saat modelnya diganti. Keterangan ini ditampilkan di pemilih supaya pemakai tahu
// cakupan pilihannya sebelum menggantinya, bukan setelah tagihan kreditnya naik.
const TIER_USE = {
  reasoning: 'Interogasi, Stack, Skema Data, Kontrak Teknis, dan Audit',
  draft: 'Brief, Fitur, Alur & Halaman, Task, dan Aturan Agent',
  fast: 'Sub-fitur, pencocokan task, dan chat PRD'
};

const userCode = () => {
  const pick = (n) => Array.from({ length: n }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
  return `${pick(4)}-${pick(4)}`;
};

function liveStats() {
  return get(`SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM plans) AS plans,
      (SELECT COUNT(*) FROM tasks) AS tasks,
      (SELECT COUNT(*) FROM tasks WHERE status = 'done') AS tasks_done,
      (SELECT COUNT(*) FROM documents WHERE content <> '') AS docs`);
}

export function register(router) {
  /* --------------------------------------------------------------- health */

  router.get('/api/health', async (req, res) => {
    let dbOk = true;
    let dbError = '';
    try {
      get('SELECT 1 AS x');
    } catch (err) {
      dbOk = false;
      dbError = err.message;
    }

    const catalog = catalogInfo();
    const tiers = tierReport();
    const tierReady = Object.fromEntries(
      Object.entries(tiers).map(([t, models]) => [t, models.filter((m) => m.inCatalog !== false && !m.cooling).length])
    );

    const llmOk = Boolean(CFG.apiKey) && Object.values(tierReady).every((n) => n > 0);
    const ok = dbOk && llmOk && !CFG.problems.length;
    const status = ok ? 200 : 503;
    const uptimeSeconds = Math.round((Date.now() - STARTED) / 1000);

    // Rinciannya menyebut alamat gateway model dan path basis data. Tidak ada
    // alasan menyiarkan itu ke siapa pun yang membuka domainnya, sementara
    // seluruh halaman aplikasi memang sudah di balik login.
    //
    // Healthcheck Docker tidak terpengaruh: ia hanya membaca kode status, dan
    // kode statusnya tetap 200/503 seperti sebelumnya.
    let viewer = null;
    try {
      viewer = requireUser(req);
    } catch {
      /* anonim: cukup kesimpulannya */
    }
    if (!viewer) return json(res, status, { ok, uptimeSeconds });

    json(res, status, {
      ok,
      uptimeSeconds,
      db: { ok: dbOk, error: dbError, path: CFG.dbPath },
      llm: {
        ok: llmOk,
        gateway: CFG.baseUrl,
        keyPresent: Boolean(CFG.apiKey),
        catalog,
        tierReady
      },
      problems: CFG.problems,
      warnings: CFG.warnings
    });
  });

  // Dulu ada /api/config di sini. Dihapus: tidak ada satu pun pemanggilnya —
  // klien web memakai /api/auth/config — sementara ia menyiarkan nama-nama model
  // dan seluruh isi CFG.problems ke pengunjung yang belum masuk.

  /* ------------------------------------------------------------ pilih model */

  /**
   * Katalog model gateway beserta kesehatannya, plus asal-usul pilihan tiap tier.
   * `planId` opsional: kalau diisi, timpaan plan itu ikut dilaporkan.
   *
   * Hak akses plan tetap diperiksa lewat planFor — daftar model boleh dilihat
   * siapa saja yang sudah masuk, tapi timpaan sebuah plan tidak.
   */
  router.get('/api/models', (req, res, { url }) => {
    const user = requireUser(req);
    const planId = url.searchParams.get('planId') || null;
    const perPlan = planId ? planPrefs(planFor(user, planId).id) : null;
    const global = globalPrefs();

    const tiers = {};
    for (const tier of TIERS) {
      const chain = effectiveChain(tier, planId);
      tiers[tier] = {
        use: TIER_USE[tier] || '',
        env: CFG.chains[tier] || [],
        global: global[tier],
        plan: perPlan ? perPlan[tier] : null,
        chain,
        effective: chain[0] || ''
      };
    }

    json(res, 200, {
      models: catalogList(),
      tiers,
      catalog: catalogInfo(),
      canEditGlobal: user.role === 'admin'
    });
  });

  /**
   * Setelan global. Khusus admin: ini menentukan model yang dipakai SEMUA plan
   * milik semua orang, jadi ikut menentukan pemakaian kredit bersama.
   */
  router.put('/api/settings/models', async (req, res) => {
    requireAdmin(req);
    const body = await readJson(req);
    const wanted = body?.models && typeof body.models === 'object' ? body.models : body || {};

    const clean = normalizePrefs(wanted);
    for (const [tier, want] of Object.entries(wanted)) {
      if (want && !clean[tier]) throw badRequest(`Nama model untuk tier "${tier}" tidak valid`);
    }

    json(res, 200, { models: setGlobalPrefs(clean), tiers: tierReport() });
  });

  /* -------------------------------------------------------------- statistik */

  // Angka ini hanya tampil di beranda, dan beranda ada di balik login
  // (App.jsx membungkusnya dengan <Protected>). Jadi tidak ada gunanya terbuka.
  router.get('/api/stats', (req, res) => {
    requireUser(req);
    json(res, 200, liveStats());
  });

  // Penghitung hidup di halaman depan, seperti aplikasi rujukan.
  router.get('/api/stats-stream', (req, res) => {
    requireUser(req);
    const sse = openSse(req, res);
    const push = () => sse.emit('stats', liveStats());
    push();
    const timer = setInterval(() => {
      if (sse.closed) return clearInterval(timer);
      push();
    }, 10000);
    timer.unref?.();
    sse.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  });

  /* ------------------------------------------------------------------ admin */

  router.get('/api/admin/overview', (req, res, { url }) => {
    requireAdmin(req);
    const since = url.searchParams.get('since') || null;

    json(res, 200, {
      stats: liveStats(),
      users: all(
        `SELECT u.id, u.email, u.name, u.role, u.created_at,
                (SELECT COUNT(*) FROM plans p JOIN workspace_members m ON m.workspace_id = p.workspace_id
                  WHERE m.user_id = u.id) AS plan_count
         FROM users u ORDER BY u.created_at`
      ),
      usage: usageSummary({ sinceIso: since }),
      tiers: tierReport(),
      catalog: catalogInfo(),
      recentPlans: all(
        `SELECT p.id, p.name, p.updated_at, w.name AS workspace
         FROM plans p JOIN workspaces w ON w.id = p.workspace_id
         ORDER BY p.updated_at DESC LIMIT 20`
      )
    });
  });

  router.post('/api/admin/refresh-catalog', async (req, res) => {
    requireAdmin(req);
    await refreshCatalog({ force: true });
    json(res, 200, { catalog: catalogInfo(), tiers: tierReport() });
  });

  router.get('/api/usage', (req, res, { url }) => {
    const user = requireUser(req);
    const planId = url.searchParams.get('planId');
    json(res, 200, usageSummary({ planId, sinceIso: url.searchParams.get('since') }));
  });

  /* -------------------------------------------------------------- login CLI */

  /**
   * Alur device-code. CLI meminta kode, pengguna menyetujuinya di browser pada
   * halaman /cli-auth, lalu CLI menjemput tokennya. Token tidak pernah lewat
   * argumen terminal atau riwayat shell.
   */
  router.post('/api/cli/device', async (req, res) => {
    assertRateLimit(`cli-device:${clientIp(req)}`, { max: 10, windowMs: 300000 });

    const code = newId(32);
    const uc = userCode();
    run(
      'INSERT INTO cli_pending (code, user_code, approved, created_at, expires_at) VALUES (?, ?, 0, ?, ?)',
      code,
      uc,
      nowIso(),
      new Date(Date.now() + 600000).toISOString()
    );

    json(res, 201, {
      deviceCode: code,
      userCode: uc,
      verifyUrl: `${CFG.appUrl || ''}/cli-auth`,
      expiresInSeconds: 600,
      intervalSeconds: 3
    });
  });

  router.post('/api/cli/poll', async (req, res) => {
    const { deviceCode } = await readJson(req);
    const row = get('SELECT * FROM cli_pending WHERE code = ?', deviceCode);

    if (!row) throw notFound('Kode tidak dikenal atau sudah dipakai');
    if (new Date(row.expires_at).getTime() < Date.now()) {
      run('DELETE FROM cli_pending WHERE code = ?', deviceCode);
      throw badRequest('Kode sudah kedaluwarsa, ulangi login');
    }
    if (!row.approved) return json(res, 200, { status: 'menunggu' });

    run('DELETE FROM cli_pending WHERE code = ?', deviceCode);
    json(res, 200, { status: 'disetujui', token: row.token });
  });

  // Dipanggil dari halaman /cli-auth oleh pengguna yang sudah masuk.
  router.post('/api/cli/approve', async (req, res) => {
    // Kode pengguna hanya 8 karakter. Ruang tebakannya besar, tapi menyamakan
    // penjagaannya dengan /api/cli/device lebih murah daripada mengandalkan itu.
    assertRateLimit(`cli-approve:${clientIp(req)}`, { max: 20, windowMs: 300000 });
    const user = requireUser(req);
    const { userCode: uc, name } = await readJson(req);

    const row = get('SELECT * FROM cli_pending WHERE user_code = ?', String(uc || '').trim().toUpperCase());
    if (!row) throw notFound('Kode tidak ditemukan. Periksa lagi yang tampil di terminal.');
    if (new Date(row.expires_at).getTime() < Date.now()) throw badRequest('Kode sudah kedaluwarsa');
    if (row.approved) throw badRequest('Kode itu sudah dipakai');

    const token = createCliToken(user.id, name || 'CLI');
    run('UPDATE cli_pending SET approved = 1, token = ? WHERE code = ?', token, row.code);
    json(res, 200, { ok: true });
  });

  /** Ringkasan semua plan yang bisa diakses pemakai token. Dipakai `rancang plans`. */
  router.get('/api/cli/plans', (req, res) => {
    const user = requireUser(req);
    const ids = workspacesOf(user.id).map((w) => w.id);
    if (!ids.length) return json(res, 200, { plans: [] });

    const marks = ids.map(() => '?').join(',');
    json(res, 200, {
      plans: all(
        `SELECT p.id, p.name, p.updated_at, w.name AS workspace,
           (SELECT COUNT(*) FROM tasks t WHERE t.plan_id = p.id) AS task_count,
           (SELECT COUNT(*) FROM tasks t WHERE t.plan_id = p.id AND t.status = 'done') AS task_done
         FROM plans p JOIN workspaces w ON w.id = p.workspace_id
         WHERE p.workspace_id IN (${marks}) ORDER BY p.updated_at DESC`,
        ...ids
      )
    });
  });
}
