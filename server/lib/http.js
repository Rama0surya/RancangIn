// Pembantu HTTP tingkat rendah. Tidak ada framework: Node built-in saja.

import { CFG } from '../config.js';
import { pickClientIp, pickSecure } from './net.js';
import { ModelError } from '../llm/client.js';
import { publicMessage } from '../llm/messages.js';

export class HttpError extends Error {
  constructor(status, message, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export const badRequest = (m, d) => new HttpError(400, m, d);
export const unauthorized = (m = 'Belum masuk') => new HttpError(401, m);
export const forbidden = (m = 'Tidak punya akses') => new HttpError(403, m);
export const notFound = (m = 'Tidak ditemukan') => new HttpError(404, m);
export const conflict = (m, d) => new HttpError(409, m, d);

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
};

export function json(res, status, body, headers = {}) {
  const data = JSON.stringify(body ?? null);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    ...BASE_HEADERS,
    ...headers
  });
  res.end(data);
}

export function text(res, status, body, headers = {}) {
  const data = Buffer.from(String(body ?? ''), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': data.length,
    ...BASE_HEADERS,
    ...headers
  });
  res.end(data);
}

export function buffer(res, status, buf, headers = {}) {
  res.writeHead(status, {
    'Content-Length': buf.length,
    ...BASE_HEADERS,
    ...headers
  });
  res.end(buf);
}

export function sendError(res, err) {
  // Kegagalan penyedia model bukan bug server. 500 menyuruh klien menyerah; 503
  // mengatakan yang sebenarnya — coba lagi sebentar lagi. Terukur: generate sub-fitur
  // saat saldo penyedia habis membalas 500, padahal pesannya sendiri sudah berbunyi
  // "Server sedang sibuk. Coba lagi sebentar lagi."
  const status =
    err instanceof HttpError ? err.status : err instanceof ModelError && err.retryable ? 503 : 500;

  // Kegagalan model tidak boleh keluar apa adanya: pesannya menyebut saldo, kuota,
  // dan nama penyedia. publicMessage() meneruskan kesalahan lain tanpa diubah,
  // jadi pesan seperti "Tahap masih terkunci" tetap sampai utuh ke pengguna.
  const payload = { error: (err instanceof ModelError ? publicMessage(err) : err?.message) || 'Kesalahan internal' };
  if (err?.detail !== undefined) payload.detail = err.detail;

  // Yang dicatat ke log tetap kesalahan aslinya — itu yang dibaca admin.
  if (status >= 500 || err instanceof ModelError) console.error('[http]', err);
  if (res.headersSent) return res.end();
  json(res, status, payload);
}

/** Baca body JSON dengan batas ukuran. Body kosong dianggap objek kosong. */
export async function readJson(req, limit = 2_000_000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw badRequest('Body terlalu besar');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw badRequest('Body bukan JSON yang valid');
  }
}

export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function cookieHeader(name, value, { maxAge, secure, httpOnly = true, sameSite = 'Lax', path = '/' } = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) bits.push('HttpOnly');
  if (secure) bits.push('Secure');
  if (maxAge !== undefined) bits.push(`Max-Age=${maxAge}`);
  return bits.join('; ');
}

/**
 * Apakah permintaan sampai lewat HTTPS (langsung atau lewat reverse proxy).
 * Header X-Forwarded-Proto hanya dipercaya kalau TRUST_PROXY diisi.
 */
export function isSecureRequest(req) {
  return pickSecure({
    encrypted: Boolean(req.socket?.encrypted),
    forwardedProto: req.headers['x-forwarded-proto'],
    trustProxy: CFG.trustProxy
  });
}

/**
 * Alamat pemanggil, dipakai sebagai kunci pembatas laju.
 * Aturan pemilihannya — dan kenapa memilih potongan yang salah pernah membuat
 * pembatas laju bisa dilewati sepenuhnya — ada di lib/net.js.
 */
export function clientIp(req) {
  return pickClientIp({
    forwardedFor: req.headers['x-forwarded-for'],
    socketAddress: req.socket?.remoteAddress,
    trustProxy: CFG.trustProxy
  });
}

/**
 * Penjaga CSRF sederhana. Cookie sesi memakai SameSite=Lax sehingga permintaan
 * lintas situs tidak membawa cookie untuk metode non-GET; header khusus di bawah
 * memberi lapisan kedua karena form HTML biasa tidak bisa mengirimnya.
 */
export function assertSameOrigin(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  if (req.headers['x-rancang-client']) return;
  const origin = req.headers.origin;
  if (!origin) return; // klien non-browser (CLI) tidak mengirim Origin
  const host = req.headers.host;
  try {
    if (new URL(origin).host === host) return;
  } catch {
    /* origin tidak valid */
  }
  throw forbidden('Permintaan lintas situs ditolak');
}
