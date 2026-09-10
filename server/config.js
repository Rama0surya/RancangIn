// Konfigurasi terpusat. Dibaca sekali saat start.
//
// Masalah konfigurasi dikumpulkan ke CFG.problems, bukan dilempar sebagai exception.
// Alasannya operasional: di Docker dengan `restart: unless-stopped`, proses yang mati
// saat boot menghasilkan restart loop yang menyembunyikan pesan aslinya. Lebih baik
// server tetap hidup, /api/health melaporkan tidak sehat, dan UI menampilkan
// penyebabnya. Set STRICT_ENV=1 kalau memang ingin proses berhenti.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Muat .env tanpa dependensi. Environment variable asli selalu menang atas isi file. */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    const quoted =
      (val.startsWith('"') && val.endsWith('"') && val.length > 1) ||
      (val.startsWith("'") && val.endsWith("'") && val.length > 1);
    if (quoted) val = val.slice(1, -1);
    else val = val.replace(/\s+#.*$/, '').trim(); // komentar inline hanya untuk nilai tanpa kutip
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadEnvFile(path.join(ROOT, '.env'));

const problems = [];

// Dibedakan dari problems dengan sengaja. `problems` berarti ADA YANG RUSAK dan
// /api/health membalas 503 — yang di Docker membuat container ditandai unhealthy.
// `warnings` berarti "jalan, tapi sebaiknya diperbaiki". Menaruh saran di problems
// pernah membuat container permanen unhealthy hanya karena satu setelan opsional.
const warnings = [];

const str = (name, fallback = '') => (process.env[name] ?? '').trim() || fallback;
const int = (name, fallback) => {
  const raw = (process.env[name] ?? '').trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    problems.push(`${name} bukan angka: "${raw}" — dipakai default ${fallback}`);
    return fallback;
  }
  return n;
};
const bool = (name, fallback) => {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'ya', 'on'].includes(raw);
};

/* ------------------------------------------------------------------- model */

// Rantai default berasal dari probe langsung ke gateway, dan diperbarui setiap kali
// keadaan penyedianya berubah. Terakhir diukur 10 September 2026:
//
//   ds/*            hidup kembali dan paling cepat (~0,8 detik untuk balasan pendek)
//   kr/claude-*     hidup, tapi menagih kredit dan jauh lebih lambat
//   gemini/*flash*  gratis, sering 429
//   openai/* gc/*   kredit habis / 403
//
// kr/claude-sonnet-4.5 sengaja TIDAK memimpin rantai mana pun lagi: ia model
// termahal di gateway ini dan dulu memimpin dua tier sekaligus. kr/claude-haiku-4.5
// tetap jadi jaring pengaman terakhir karena murah dan terbukti tidak pernah gagal.
//
// Varian -thinking dan -agentic tetap dihindari: seluruhnya membalas
// 400 REQUEST_BODY_INVALID di gateway ini untuk bentuk body apa pun.
//
// Ini hanya NILAI AWAL. Ganti lewat halaman Setelan (tanpa restart) atau MODEL_* di .env.
const DEFAULT_CHAINS = {
  reasoning: ['ds/deepseek-v4-flash', 'ds/deepseek-v4-pro', 'gemini/gemini-3.7-flash', 'kr/claude-haiku-4.5'],
  draft: ['ds/deepseek-v4-flash', 'ds/deepseek-v4-pro', 'gemini/gemini-3.8-flash', 'kr/claude-haiku-4.5'],
  fast: ['ds/deepseek-v4-flash', 'gemini/gemini-3.8-flash', 'kr/claude-haiku-4.5']
};

/** Satu variabel boleh berisi beberapa model dipisah koma: yang pertama utama, sisanya cadangan. */
function chain(envName, fallback) {
  const raw = str(envName);
  if (!raw) return [...fallback];
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : [...fallback];
}

/* ------------------------------------------------------------------ secret */

// Kunci sesi harus stabil lintas restart, kalau tidak semua orang ter-logout tiap deploy.
// Kalau APP_SECRET tidak diisi, kunci dibuat sekali lalu disimpan di dalam DATA_DIR.
function resolveSecret(dataDir) {
  const fromEnv = str('APP_SECRET');
  if (fromEnv) return fromEnv;
  const file = path.join(dataDir, '.secret');
  try {
    if (fs.existsSync(file)) {
      const v = fs.readFileSync(file, 'utf8').trim();
      if (v.length >= 32) return v;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, generated, { mode: 0o600 });
    return generated;
  } catch (err) {
    problems.push(`Tidak bisa menulis ${file} (${err.message}). Sesi akan hangus tiap restart — isi APP_SECRET di .env.`);
    return crypto.randomBytes(32).toString('hex');
  }
}

const dataDir = path.resolve(ROOT, str('DATA_DIR', './data'));

export const CFG = {
  env: str('NODE_ENV', 'development'),
  production: str('NODE_ENV', 'development') === 'production',

  // Semua penyedia di gateway ini memakai bentuk permintaan OpenAI-compatible.
  // Hanya "anthropic" yang memakai bentuk /v1/messages.
  provider: str('LLM_PROVIDER', 'openai').toLowerCase(),
  baseUrl: str('LLM_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
  apiKey: str('LLM_API_KEY'),

  chains: {
    reasoning: chain('MODEL_REASONING', DEFAULT_CHAINS.reasoning),
    draft: chain('MODEL_DRAFT', DEFAULT_CHAINS.draft),
    fast: chain('MODEL_FAST', DEFAULT_CHAINS.fast)
  },

  // Batas panjang jawaban per panggilan — BATAS, bukan tagihan.
  //
  // 16.000, bukan 12.000: model reasoning seperti ds/deepseek-v4-flash menghitung
  // token BERPIKIR ke dalam batas yang sama dengan jawabannya, dan porsi berpikir
  // itu terukur 2.348-3.472 token. Dengan batas lama, dokumen panjang seperti tahap
  // Task kehilangan seperempat ruangnya sebelum satu kalimat ditulis.
  // Pada tahap Audit — prompt terbesar di pipeline, 77 ribu karakter — porsi
  // berpikirnya terukur 13.181 sampai 25.073 token untuk prompt yang sama persis.
  // 32.000 memberi ruang untuk ujung atas ayunan itu ditambah dokumennya. Router
  // mencoba sekali lagi kalau toh masih kosong; lihat streamTier di llm/router.js.
  maxTokens: int('MAX_TOKENS', 32000),
  temperature: Number(str('TEMPERATURE', '0.3')),
  requestTimeoutMs: int('LLM_TIMEOUT_MS', 300000),
  catalogRefreshMs: int('MODEL_CATALOG_REFRESH_MS', 600000),
  cooldownMs: int('MODEL_COOLDOWN_MS', 300000),

  port: int('PORT', 8710),
  host: str('HOST', '127.0.0.1'),
  dataDir,
  dbPath: path.join(dataDir, 'rancang.db'),
  appUrl: str('APP_URL', '').replace(/\/+$/, ''),

  secret: resolveSecret(dataDir),
  sessionDays: int('SESSION_DAYS', 30),
  allowSignup: bool('ALLOW_SIGNUP', true),
  inviteCode: str('SIGNUP_INVITE_CODE'),

  // Berapa lapis reverse proxy tepercaya di depan aplikasi. 0 berarti header
  // X-Forwarded-* diabaikan sepenuhnya — itulah yang benar kalau port aplikasi
  // langsung dihadapkan ke jaringan. Di belakang nginx, isi 1.
  trustProxy: int('TRUST_PROXY', 0),

  strict: bool('STRICT_ENV', false),
  problems,
  warnings
};

if (!CFG.apiKey) {
  problems.push('LLM_API_KEY belum diisi — semua pemanggilan model akan gagal.');
}
if (!CFG.baseUrl) {
  problems.push('LLM_BASE_URL belum diisi.');
}
if (!Number.isFinite(CFG.temperature)) CFG.temperature = 0.3;

if (CFG.production && CFG.trustProxy < 1) {
  // Aplikasi tetap jalan. Tapi tanpa ini, pembatas laju memakai alamat container
  // (selalu sama untuk semua orang) dan cookie sesi kehilangan flag Secure meski
  // dilayani lewat HTTPS.
  warnings.push(
    'TRUST_PROXY=0 di mode production — kalau ada nginx di depan, isi TRUST_PROXY=1 supaya pembatas laju melihat alamat pengunjung yang sebenarnya.'
  );
}

if (CFG.production && CFG.host === '127.0.0.1') {
  // Di dalam container, mengikat ke loopback membuat port tidak terjangkau dari luar.
  problems.push('HOST=127.0.0.1 di mode production — di Docker gunakan HOST=0.0.0.0.');
}

export const configProblems = problems;
export const configWarnings = warnings;

export function assertConfig() {
  if (CFG.strict && problems.length) {
    for (const p of problems) console.error(`  konfigurasi: ${p}`);
    console.error('STRICT_ENV aktif — proses dihentikan.');
    process.exit(1);
  }
}
