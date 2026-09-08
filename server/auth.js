// Identitas, sesi, dan pembatasan laju.
//
// Tanpa dependensi npm: scrypt dan HMAC diambil dari node:crypto. Token sesi
// disimpan sebagai hash, bukan nilai aslinya, supaya isi tabel sessions tidak
// cukup untuk membajak akun kalau file database ikut terbawa.

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { CFG } from './config.js';
import { get, all, run, newId, nowIso, tx, slugify, uniqueSlug } from './db.js';
import { parseCookies, cookieHeader, isSecureRequest, unauthorized, badRequest } from './lib/http.js';

const scrypt = promisify(crypto.scrypt);

export const SESSION_COOKIE = 'rancang_session';
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/* ------------------------------------------------------------ kata sandi */

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = await scrypt(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p)
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- token */

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

/* --------------------------------------------------------------- pemakai */

const normalizeEmail = (e) => String(e || '').trim().toLowerCase();

export const findUserByEmail = (email) => get('SELECT * FROM users WHERE email = ?', normalizeEmail(email));
export const findUserById = (id) => get('SELECT * FROM users WHERE id = ?', id);
export const countUsers = () => get('SELECT COUNT(*) AS n FROM users').n;

export function publicUser(u) {
  if (!u) return null;
  return { id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.created_at };
}

/**
 * Buat akun. Pengguna pertama otomatis jadi admin — server pribadi tidak punya
 * jalur lain untuk melahirkan admin pertama.
 */
export async function createUser({ email, password, name }) {
  const mail = normalizeEmail(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw badRequest('Format email tidak valid');
  if (String(password || '').length < 8) throw badRequest('Kata sandi minimal 8 karakter');
  if (findUserByEmail(mail)) throw badRequest('Email itu sudah terdaftar');

  const passwordHash = await hashPassword(password);
  const isFirst = countUsers() === 0;
  const id = newId();
  const displayName = String(name || '').trim() || mail.split('@')[0];

  return tx(() => {
    run(
      'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      mail,
      passwordHash,
      displayName,
      isFirst ? 'admin' : 'user',
      nowIso()
    );

    // Tiap pengguna punya satu workspace pribadi supaya tidak ada layar kosong
    // tanpa tempat menaruh plan pertama.
    const wsId = newId();
    run(
      'INSERT INTO workspaces (id, owner_id, name, slug, created_at) VALUES (?, ?, ?, ?, ?)',
      wsId,
      id,
      `Workspace ${displayName}`,
      uniqueSlug('workspaces', 'slug', slugify(displayName, 'workspace')),
      nowIso()
    );
    run(
      'INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      wsId,
      id,
      'owner',
      nowIso()
    );

    return findUserById(id);
  });
}

/* ----------------------------------------------------------------- sesi */

export function createSession(userId) {
  const token = randomToken();
  const expires = new Date(Date.now() + CFG.sessionDays * 86400000).toISOString();
  run(
    'INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    sha256(token),
    userId,
    nowIso(),
    expires
  );
  return { token, expires };
}

export function destroySession(token) {
  if (token) run('DELETE FROM sessions WHERE id = ?', sha256(token));
}

export function sessionCookie(token, req) {
  return cookieHeader(SESSION_COOKIE, token, {
    maxAge: CFG.sessionDays * 86400,
    secure: isSecureRequest(req),
    sameSite: 'Lax'
  });
}

export function clearCookie(req) {
  return cookieHeader(SESSION_COOKIE, '', { maxAge: 0, secure: isSecureRequest(req) });
}

function userFromSessionToken(token) {
  if (!token) return null;
  const row = get(
    `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    sha256(token)
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    run('DELETE FROM sessions WHERE id = ?', sha256(token));
    return null;
  }
  return row;
}

/* ------------------------------------------------------------ token CLI */

export function createCliToken(userId, name = '') {
  const token = `rcg_${randomToken()}`;
  run(
    'INSERT INTO cli_tokens (id, user_id, token_hash, name, created_at) VALUES (?, ?, ?, ?, ?)',
    newId(),
    userId,
    sha256(token),
    String(name || '').slice(0, 60),
    nowIso()
  );
  return token;
}

export const listCliTokens = (userId) =>
  all('SELECT id, name, created_at, last_used_at FROM cli_tokens WHERE user_id = ? ORDER BY created_at DESC', userId);

export const revokeCliToken = (userId, id) =>
  run('DELETE FROM cli_tokens WHERE id = ? AND user_id = ?', id, userId).changes > 0;

function userFromCliToken(token) {
  if (!token) return null;
  const hash = sha256(token);
  const row = get('SELECT u.* FROM cli_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?', hash);
  if (row) run('UPDATE cli_tokens SET last_used_at = ? WHERE token_hash = ?', nowIso(), hash);
  return row || null;
}

/* -------------------------------------------------------- pintu masuk */

/** Kenali pemakai dari cookie sesi (browser) atau Bearer token (CLI). */
export function currentUser(req) {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) {
    const fromCli = userFromCliToken(auth.slice(7).trim());
    if (fromCli) return fromCli;
  }
  return userFromSessionToken(parseCookies(req)[SESSION_COOKIE]);
}

export function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw unauthorized();
  return user;
}

export function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== 'admin') throw unauthorized('Butuh hak admin');
  return user;
}

/* ------------------------------------------------------- pembatas laju */

// Jendela geser sederhana di memori. Cukup untuk satu proses; tujuannya menahan
// tebak-tebakan kata sandi, bukan menahan serangan terdistribusi.
const buckets = new Map();

export function rateLimit(key, { max = 10, windowMs = 60000 } = {}) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  buckets.set(key, hits);
  return { allowed: hits.length <= max, remaining: Math.max(0, max - hits.length) };
}

export function assertRateLimit(key, opts) {
  if (!rateLimit(key, opts).allowed) {
    const err = new Error('Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.');
    err.status = 429;
    throw err;
  }
}

const sweeper = setInterval(() => {
  const cutoff = Date.now() - 600000;
  for (const [k, hits] of buckets) {
    const live = hits.filter((t) => t > cutoff);
    if (live.length) buckets.set(k, live);
    else buckets.delete(k);
  }
  run("DELETE FROM sessions WHERE expires_at < ?", nowIso());
  run("DELETE FROM cli_pending WHERE expires_at < ?", nowIso());
}, 600000);
sweeper.unref?.();
