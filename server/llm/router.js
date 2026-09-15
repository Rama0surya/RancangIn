// Pemilihan model, kesehatan, dan pencadangan.
//
// Kenapa ini ada: pool penyedia di gateway hidup-mati sendiri. Saat ditulis, kr/* dan
// gemini/*flash* menjawab sementara openai/* (429), ds/* (402), dan gc/* (403) tidak —
// dan pesan errornya membawa "reset after 2m", artinya bisa pulih. Jadi model yang gagal
// didinginkan sementara, bukan dicoret, dan permintaan jatuh ke cadangan berikutnya
// tanpa pengguna melihat kegagalan.

import { CFG } from '../config.js';
import { streamModel, ModelError } from './client.js';
import { normalizePrefs as normalizePrefsFor, resolveChain } from './chain.js';
import { publicSkipReason } from './messages.js';
import { all, get, run, newId, nowIso } from '../db.js';

/* ------------------------------------------------------------- katalog */

let catalog = null; // Set<string> | null (null = belum berhasil diambil)
let catalogAt = 0;
let catalogError = '';

export async function refreshCatalog({ force = false } = {}) {
  if (!force && catalog && Date.now() - catalogAt < CFG.catalogRefreshMs) return catalog;
  if (!CFG.apiKey) {
    catalogError = 'LLM_API_KEY kosong';
    return catalog;
  }
  try {
    const res = await fetch(`${CFG.baseUrl}/models`, {
      headers: { authorization: `Bearer ${CFG.apiKey}` },
      signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const ids = (json?.data || []).map((m) => m.id).filter(Boolean);
    if (!ids.length) throw new Error('katalog kosong');
    catalog = new Set(ids);
    catalogAt = Date.now();
    catalogError = '';
  } catch (err) {
    catalogError = err.message;
    // Katalog lama tetap dipakai; kalau belum pernah ada, biarkan null supaya
    // rantai model tidak tersaring habis dan tetap dicoba apa adanya.
  }
  return catalog;
}

/* ------------------------------------------------------- pilihan model */

// Tiga sumber preferensi, dari yang paling khusus ke paling umum:
//   1. timpaan per plan   (kolom plans.model_overrides)
//   2. setelan global     (app_settings key='models', diubah admin lewat UI)
//   3. rantai .env        (CFG.chains — nilai awal sekaligus jaring pengaman)
//
// Pilihan pengguna ditaruh di DEPAN rantai, bukan menggantikannya. Jadi kalau
// model pilihan ternyata mati atau hilang dari katalog, pencadangan yang sudah
// ada tetap menyelamatkan pekerjaan — bedanya sekarang pemakai diberi tahu.

export const TIERS = Object.keys(CFG.chains);

/** Bentuk baku preferensi: satu kunci per tier, isinya string model atau null. */
export const normalizePrefs = (raw) => normalizePrefsFor(raw, TIERS);

export { resolveChain };

let globalPrefCache = null;

export function globalPrefs() {
  if (globalPrefCache) return globalPrefCache;
  let parsed = null;
  try {
    const row = get('SELECT value FROM app_settings WHERE key = ?', 'models');
    if (row?.value) parsed = JSON.parse(row.value);
  } catch {
    // Tabel belum ada atau isinya rusak: anggap tidak ada preferensi dan pakai .env.
  }
  globalPrefCache = normalizePrefs(parsed);
  return globalPrefCache;
}

export function setGlobalPrefs(raw) {
  const clean = normalizePrefs(raw);
  run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('models', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    JSON.stringify(clean),
    nowIso()
  );
  globalPrefCache = clean; // cache diganti langsung, bukan sekadar dibatalkan
  return clean;
}

/* ------------------------------------------------- saklar darurat cadangan */

// Bawaannya MATI: model yang dipilih admin adalah satu-satunya yang dipakai.
// Dinyalakan sementara kalau saldo penyedia utama belum terisi dan pekerjaan
// tetap harus jalan lewat rantai .env.
let allowFallbackCache = null;

export function allowFallback() {
  if (allowFallbackCache !== null) return allowFallbackCache;
  let on = false;
  try {
    const row = get('SELECT value FROM app_settings WHERE key = ?', 'allow_fallback');
    on = String(row?.value ?? '0') === '1';
  } catch {
    // Tabel belum ada saat pemeriksaan dini: strict adalah bawaan yang aman.
  }
  allowFallbackCache = on;
  return on;
}

export function setAllowFallback(on) {
  const value = on ? '1' : '0';
  run(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('allow_fallback', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    value,
    nowIso()
  );
  allowFallbackCache = Boolean(on);
  return allowFallbackCache;
}

export function planPrefs(planId) {
  if (!planId) return normalizePrefs(null);
  try {
    const row = get('SELECT model_overrides FROM plans WHERE id = ?', planId);
    return normalizePrefs(row?.model_overrides ? JSON.parse(row.model_overrides) : null);
  } catch {
    return normalizePrefs(null);
  }
}

const tierKey = (tier) => (CFG.chains[tier] ? tier : 'draft');

/** Model yang diminta pemakai untuk tier ini, atau null kalau ikut .env. */
export function preferredModel(tier, planId = null) {
  const key = tierKey(tier);
  return planPrefs(planId)[key] || globalPrefs()[key] || null;
}

/** Rantai lengkap yang benar-benar akan dicoba, sebelum penyaringan katalog. */
export function effectiveChain(tier, planId = null) {
  const key = tierKey(tier);
  return resolveChain({
    chain: CFG.chains[key],
    planPref: planPrefs(planId)[key],
    globalPref: globalPrefs()[key],
    strict: !allowFallback()
  });
}

/* ----------------------------------------------------------- kesehatan */

const health = new Map(); // model -> { coolingUntil, lastError, fails, oks }

const MAX_BACKOFF_MS = 600000; // 10 menit

const stateOf = (model) => {
  let s = health.get(model);
  if (!s) {
    s = { coolingUntil: 0, lastError: '', fails: 0, oks: 0, streak: 0 };
    health.set(model, s);
  }
  return s;
};

const isCooling = (model) => stateOf(model).coolingUntil > Date.now();

function markFail(model, err) {
  const s = stateOf(model);
  s.fails++;
  s.streak++;
  s.lastError = err.message;

  // Gateway sering menjanjikan pemulihan terlalu optimistis — terukur langsung:
  // gemini flash membalas "reset after 2s" lalu tetap 429 pada percobaan berikutnya.
  // Jadi kalau model yang sama gagal berturut-turut, jeda digandakan sendiri supaya
  // permintaan selanjutnya tidak membuang satu perjalanan bolak-balik lagi.
  // Jeda panjang dari penyedia (404 enam jam, 402 tiga puluh menit) tetap menang.
  const hinted = err.cooldownMs || CFG.cooldownMs;
  const backoff = Math.min(MAX_BACKOFF_MS, 5000 * 2 ** (s.streak - 1));
  const ms = Math.max(hinted, backoff);

  s.coolingUntil = Date.now() + ms;
  console.warn(
    `[llm] ${model} didinginkan ${Math.round(ms / 1000)}s (gagal ke-${s.streak} berturut) — ${err.message.slice(0, 140)}`
  );
}

function markOk(model) {
  const s = stateOf(model);
  s.oks++;
  s.streak = 0;
  s.coolingUntil = 0;
  s.lastError = '';
}

/**
 * Model dalam rantai tier ini, dengan status masing-masing. Untuk /api/health dan admin.
 * Yang dilaporkan adalah rantai EFEKTIF — sudah termasuk setelan global — supaya
 * kesehatan yang ditampilkan sama dengan yang benar-benar akan dijalankan.
 */
export function tierReport({ raw = false } = {}) {
  const now = Date.now();
  const out = {};
  for (const tier of TIERS) {
    const preferred = globalPrefs()[tier];
    out[tier] = effectiveChain(tier).map((model) => {
      const s = stateOf(model);
      return {
        model,
        preferred: model === preferred,
        inCatalog: catalog ? catalog.has(model) : null,
        cooling: s.coolingUntil > now,
        coolingSeconds: s.coolingUntil > now ? Math.ceil((s.coolingUntil - now) / 1000) : 0,
        fails: s.fails,
        oks: s.oks,
        // Pesan asli menyebut saldo, kuota, dan nama penyedia. Hanya admin yang
        // butuh — dan hanya admin yang boleh melihatnya.
        lastError: raw ? s.lastError : ''
      };
    });
  }
  return out;
}

export function catalogInfo() {
  return { size: catalog ? catalog.size : 0, loaded: Boolean(catalog), error: catalogError, at: catalogAt };
}

/**
 * Seluruh model yang bisa dipilih, beserta kesehatannya.
 *
 * Model yang sedang mati TIDAK disembunyikan: penyedia di gateway ini habis dan
 * terisi ulang sendiri, jadi menghilangkan pilihannya hanya membuat pemakai
 * mengira modelnya lenyap. Model yang sudah dipilih tapi tak ada di katalog juga
 * tetap ditampilkan, supaya setelan yang tersimpan tidak hilang diam-diam.
 */
export function catalogList({ raw = false } = {}) {
  const now = Date.now();
  const seen = new Set(catalog || []);
  const extra = new Set();

  const keep = (m) => {
    if (m && !seen.has(m)) extra.add(m);
  };
  for (const chain of Object.values(CFG.chains)) chain.forEach(keep);
  for (const m of Object.values(globalPrefs())) keep(m);

  // Rekam jejak diambil dari usage_log, bukan dari peta kesehatan di memori.
  // Peta itu kosong setiap kali proses dimulai ulang, sehingga model yang sudah
  // terbukti jalan berbulan-bulan akan tampil "belum pernah dipakai" tiap deploy.
  const riwayat = new Map();
  try {
    for (const r of all(
      `SELECT model, SUM(ok) AS oks, SUM(1 - ok) AS fails, MAX(created_at) AS last_at
       FROM usage_log GROUP BY model`
    )) {
      riwayat.set(r.model, r);
    }
  } catch {
    // Tabel belum ada saat pemeriksaan dini: daftar tetap berguna tanpa rekam jejak.
  }

  return [...seen, ...extra]
    .sort((a, b) => a.localeCompare(b))
    .map((model) => {
      // Sengaja health.get, bukan stateOf: melihat daftar tidak boleh membuat
      // catatan kesehatan untuk puluhan model yang belum pernah dipakai.
      const s = health.get(model);
      const log = riwayat.get(model);
      const cooling = Boolean(s && s.coolingUntil > now);
      const slash = model.indexOf('/');
      return {
        model,
        provider: slash > 0 ? model.slice(0, slash) : 'lain',
        inCatalog: catalog ? catalog.has(model) : null,
        cooling,
        coolingSeconds: cooling ? Math.ceil((s.coolingUntil - now) / 1000) : 0,
        oks: Number(log?.oks || 0),
        fails: Number(log?.fails || 0),
        lastUsedAt: log?.last_at || null,
        lastError: raw ? s?.lastError || '' : ''
      };
    });
}

/**
 * Kenapa sebuah model dilewati. Ini ditampilkan ke SEMUA pengguna lewat event
 * `fallback`, jadi isinya sengaja generik: versi lamanya menempelkan lastError
 * mentah, yang berarti "Saldo penyedia habis (402)" muncul di layar orang yang
 * tidak punya urusan dengan tagihan. Alasan aslinya tetap ada di log server dan
 * di halaman Admin.
 */
function skipReason(model) {
  if (catalog && !catalog.has(model)) return 'tidak tersedia di gateway';
  const s = health.get(model);
  if (s && s.coolingUntil > Date.now()) {
    const secs = Math.ceil((s.coolingUntil - Date.now()) / 1000);
    return `${publicSkipReason()}, dicoba lagi ~${secs}s lagi`;
  }
  return publicSkipReason();
}

/**
 * Urutan model yang akan dicoba untuk sebuah tier.
 * Model yang jelas tidak ada di katalog dibuang lebih dulu supaya tidak boros 404.
 * Kalau semua sedang didinginkan, yang paling cepat pulih tetap dicoba — lebih baik
 * satu percobaan yang mungkin gagal daripada menolak permintaan pengguna mentah-mentah.
 */
export function candidatesFor(tier, planId = null) {
  const chain = effectiveChain(tier, planId);
  const known = catalog ? chain.filter((m) => catalog.has(m)) : [...chain];
  const usable = known.length ? known : [...chain];

  const fresh = usable.filter((m) => !isCooling(m));
  if (fresh.length) return fresh;

  return [...usable].sort((a, b) => stateOf(a).coolingUntil - stateOf(b).coolingUntil).slice(0, 1);
}

/* ----------------------------------------------------------- pencatatan */

function logUsage({ userId, planId, tier, model, purpose, usage, ok }) {
  try {
    run(
      `INSERT INTO usage_log (id, user_id, plan_id, tier, model, purpose,
        prompt_tokens, completion_tokens, credits, ok, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      userId || null,
      planId || null,
      tier || '',
      model,
      purpose || '',
      Number(usage?.prompt_tokens || 0),
      Number(usage?.completion_tokens || 0),
      Number(usage?.credits ?? usage?.kiro_credits ?? 0),
      ok ? 1 : 0,
      nowIso()
    );
  } catch (err) {
    console.warn('[llm] gagal mencatat usage_log:', err.message);
  }
}

export function usageSummary({ planId = null, sinceIso = null } = {}) {
  const where = [];
  const params = [];
  if (planId) {
    where.push('plan_id = ?');
    params.push(planId);
  }
  if (sinceIso) {
    where.push('created_at >= ?');
    params.push(sinceIso);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totals = get(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens),0) AS completion_tokens,
            COALESCE(SUM(credits),0) AS credits
     FROM usage_log ${clause}`,
    ...params
  );
  const byModel = all(
    `SELECT model, COUNT(*) AS calls, COALESCE(SUM(credits),0) AS credits,
            COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens),0) AS completion_tokens
     FROM usage_log ${clause} GROUP BY model ORDER BY credits DESC`,
    ...params
  );
  return { totals, byModel };
}

/* -------------------------------------------------------------- eksekusi */

/**
 * Jalankan satu permintaan pada sebuah tier, pindah ke model cadangan saat gagal.
 *
 * Menghasilkan event yang sama dengan streamModel, ditambah:
 *   { type: 'model',    model, tier }  model yang sedang dipakai
 *   { type: 'fallback', from, to, reason }
 *                                      model PILIHAN pemakai dilewati; dikirim sekali
 *                                      saja, dan hanya kalau ada pilihan eksplisit
 *   { type: 'restart',  model }        percobaan ulang SETELAH sebagian teks terkirim;
 *                                      penerima wajib membuang teks yang sudah diterima
 *   { type: 'end', usage, finish, model, text }
 */
export async function* streamTier({
  tier = 'draft',
  system = '',
  messages,
  maxTokens,
  temperature,
  signal,
  purpose = '',
  planId = null,
  userId = null
}) {
  await refreshCatalog();

  const candidates = candidatesFor(tier, planId);
  if (!candidates.length) {
    throw new ModelError(`Tidak ada model yang bisa dipakai untuk tier "${tier}".`, { retryable: false });
  }

  // Kalau pemakai memilih model tertentu dan yang dipakai ternyata bukan itu,
  // dia harus tahu — perilaku lama diam-diam mengganti model tanpa jejak di layar.
  const preferred = preferredModel(tier, planId);
  let fallbackTold = false;

  let lastError = null;

  // Model reasoning kadang menghabiskan SELURUH anggaran token untuk berpikir dan
  // tidak menyisakan apa pun untuk jawabannya. Terukur langsung pada prompt tahap
  // Audit yang sama persis, dijalankan berulang: porsi berpikir ds/deepseek-v4-flash
  // berayun antara 13.181 dan 25.073 token — pada satu percobaan ia memakan seluruh
  // 24.000 dan mengembalikan isi kosong, sementara percobaan lain dengan prompt
  // identik berhasil.
  //
  // Jadi kekosongan itu UNDIAN, bukan sifat tetap model maupun promptnya, dan
  // memindahkannya ke model cadangan adalah jawaban yang salah — apalagi di mode
  // strict, yang memang tidak punya cadangan. Yang benar adalah mencoba model yang
  // sama sekali lagi. Ini tidak melanggar strict: modelnya tetap yang dipilih.
  //
  // Hanya untuk kode 'empty'. Kuota habis, kunci ditolak, atau body ditolak tidak
  // akan berubah hasilnya kalau diulang — mengulangnya cuma membuang waktu pemakai.
  //
  // Angkanya dinaikkan dari 1 jadi 2 setelah diukur pada plan nyata: dari tujuh kali
  // tahap Audit dijalankan, EMPAT membalas kosong. Dua diselamatkan ulangan pertama,
  // dua lagi kosong dua kali beruntun dan gagal total — dan karena Audit gerbang keras,
  // kedua kegagalan itu menghentikan seluruh pipeline. Pada undian dengan peluang
  // gagal sebesar itu, satu ulangan saja meninggalkan terlalu banyak plan mati di
  // tengah jalan. Ulangan tetap memakai MODEL YANG SAMA, jadi ini tidak melanggar
  // mode strict, dan tetap hanya untuk 'empty'.
  const ULANG_KOSONG_MAKS = 2;
  let ulangKosong = 0;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    let emitted = 0;
    let text = '';

    try {
      if (preferred && model !== preferred && !fallbackTold) {
        fallbackTold = true;
        yield { type: 'fallback', from: preferred, to: model, reason: skipReason(preferred) };
      }
      yield { type: 'model', model, tier };

      for await (const ev of streamModel({ model, system, messages, maxTokens, temperature, signal })) {
        if (ev.type === 'delta') {
          emitted++;
          text += ev.text;
          yield ev;
        } else if (ev.type === 'reasoning') {
          yield ev;
        } else if (ev.type === 'end') {
          markOk(model);
          logUsage({ userId, planId, tier, model, purpose, usage: ev.usage, ok: true });
          yield { type: 'end', usage: ev.usage, finish: ev.finish, model, text };
          return;
        }
      }
      return;
    } catch (err) {
      lastError = err;

      if (err.code === 'aborted' || signal?.aborted) throw err;

      if (!(err instanceof ModelError) || !err.retryable) {
        logUsage({ userId, planId, tier, model, purpose, usage: null, ok: false });
        throw err;
      }

      logUsage({ userId, planId, tier, model, purpose, usage: null, ok: false });

      if (err.code === 'empty' && ulangKosong < ULANG_KOSONG_MAKS) {
        ulangKosong++;
        // Sengaja TIDAK memanggil markFail: model ini tidak sedang bermasalah, dan
        // mendinginkannya justru membuat percobaan ulang di bawah ikut terhalang.
        console.warn(`[llm] ${model} mengembalikan jawaban kosong — dicoba sekali lagi dengan model yang sama`);
        if (emitted > 0) yield { type: 'restart', model };
        i--; // ulangi indeks yang sama
        continue;
      }

      markFail(model, err);

      const next = candidates[i + 1];
      if (!next) break;

      // Sebagian teks sudah sampai ke penerima; minta dibuang sebelum model baru menulis.
      if (emitted > 0) yield { type: 'restart', model: next };
    }
  }

  throw lastError || new ModelError(`Semua model untuk tier "${tier}" gagal.`, { retryable: true });
}

/** Bentuk non-stream: kumpulkan seluruh teks. Dipakai untuk keluaran JSON terstruktur. */
export async function completeTier(opts) {
  let text = '';
  let model = '';
  let finish = '';
  let usage = null;
  let fallback = null;

  for await (const ev of streamTier(opts)) {
    if (ev.type === 'delta') text += ev.text;
    else if (ev.type === 'restart') text = '';
    else if (ev.type === 'model') model = ev.model;
    else if (ev.type === 'fallback') fallback = { from: ev.from, to: ev.to, reason: ev.reason };
    else if (ev.type === 'end') {
      model = ev.model;
      finish = ev.finish;
      usage = ev.usage;
    }
  }

  // fallback diteruskan ke pemanggil supaya jalur non-stream (interogasi form,
  // sub-fitur, task) bisa memberi tahu hal yang sama seperti jalur streaming.
  return { text: text.trim(), model, finish, usage, fallback };
}

/** Dipanggil sekali saat boot: hangatkan katalog dan peringatkan model yang salah tulis. */
export async function warmUp() {
  await refreshCatalog({ force: true });
  if (!catalog) {
    console.warn(`[llm] katalog model gagal diambil (${catalogError}). Rantai model dipakai apa adanya.`);
    return;
  }
  for (const tier of TIERS) {
    const chain = effectiveChain(tier);
    const missing = chain.filter((m) => !catalog.has(m));
    if (missing.length === chain.length) {
      console.warn(`[llm] tier "${tier}": TIDAK ADA model yang cocok di katalog — ${chain.join(', ')}`);
    } else if (missing.length) {
      console.warn(`[llm] tier "${tier}": tidak ada di katalog, dilewati — ${missing.join(', ')}`);
    }
  }
  const timer = setInterval(() => refreshCatalog().catch(() => {}), CFG.catalogRefreshMs);
  timer.unref?.();
}
