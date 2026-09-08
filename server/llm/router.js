// Pemilihan model, kesehatan, dan pencadangan.
//
// Kenapa ini ada: pool penyedia di gateway hidup-mati sendiri. Saat ditulis, kr/* dan
// gemini/*flash* menjawab sementara openai/* (429), ds/* (402), dan gc/* (403) tidak —
// dan pesan errornya membawa "reset after 2m", artinya bisa pulih. Jadi model yang gagal
// didinginkan sementara, bukan dicoret, dan permintaan jatuh ke cadangan berikutnya
// tanpa pengguna melihat kegagalan.

import { CFG } from '../config.js';
import { streamModel, ModelError } from './client.js';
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

/** Model dalam rantai tier ini, dengan status masing-masing. Untuk /api/health dan admin. */
export function tierReport() {
  const now = Date.now();
  const out = {};
  for (const [tier, chain] of Object.entries(CFG.chains)) {
    out[tier] = chain.map((model) => {
      const s = stateOf(model);
      return {
        model,
        inCatalog: catalog ? catalog.has(model) : null,
        cooling: s.coolingUntil > now,
        coolingSeconds: s.coolingUntil > now ? Math.ceil((s.coolingUntil - now) / 1000) : 0,
        fails: s.fails,
        oks: s.oks,
        lastError: s.lastError
      };
    });
  }
  return out;
}

export function catalogInfo() {
  return { size: catalog ? catalog.size : 0, loaded: Boolean(catalog), error: catalogError, at: catalogAt };
}

/**
 * Urutan model yang akan dicoba untuk sebuah tier.
 * Model yang jelas tidak ada di katalog dibuang lebih dulu supaya tidak boros 404.
 * Kalau semua sedang didinginkan, yang paling cepat pulih tetap dicoba — lebih baik
 * satu percobaan yang mungkin gagal daripada menolak permintaan pengguna mentah-mentah.
 */
export function candidatesFor(tier) {
  const chain = CFG.chains[tier] || CFG.chains.draft;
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
 *   { type: 'model',   model, tier }   model yang sedang dipakai
 *   { type: 'restart', model }         percobaan ulang SETELAH sebagian teks terkirim;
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

  const candidates = candidatesFor(tier);
  if (!candidates.length) {
    throw new ModelError(`Tidak ada model yang bisa dipakai untuk tier "${tier}".`, { retryable: false });
  }

  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    let emitted = 0;
    let text = '';

    try {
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

      markFail(model, err);
      logUsage({ userId, planId, tier, model, purpose, usage: null, ok: false });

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

  for await (const ev of streamTier(opts)) {
    if (ev.type === 'delta') text += ev.text;
    else if (ev.type === 'restart') text = '';
    else if (ev.type === 'model') model = ev.model;
    else if (ev.type === 'end') {
      model = ev.model;
      finish = ev.finish;
      usage = ev.usage;
    }
  }

  return { text: text.trim(), model, finish, usage };
}

/** Dipanggil sekali saat boot: hangatkan katalog dan peringatkan model yang salah tulis. */
export async function warmUp() {
  await refreshCatalog({ force: true });
  if (!catalog) {
    console.warn(`[llm] katalog model gagal diambil (${catalogError}). Rantai model dipakai apa adanya.`);
    return;
  }
  for (const [tier, chain] of Object.entries(CFG.chains)) {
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
