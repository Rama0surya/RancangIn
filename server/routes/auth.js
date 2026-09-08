// Rute identitas: daftar, masuk, keluar, dan token untuk CLI.

import { CFG } from '../config.js';
import { json, readJson, badRequest, unauthorized, forbidden, clientIp } from '../lib/http.js';
import {
  createUser,
  findUserByEmail,
  verifyPassword,
  createSession,
  destroySession,
  sessionCookie,
  clearCookie,
  publicUser,
  countUsers,
  requireUser,
  currentUser,
  assertRateLimit,
  createCliToken,
  listCliTokens,
  revokeCliToken,
  SESSION_COOKIE
} from '../auth.js';
import { parseCookies } from '../lib/http.js';

export function register(router) {
  /** Dipanggil sebelum login: menentukan halaman mana yang ditampilkan. */
  router.get('/api/auth/config', (req, res) => {
    const first = countUsers() === 0;
    json(res, 200, {
      allowSignup: CFG.allowSignup || first,
      needsInvite: Boolean(CFG.inviteCode) && !first,
      firstRun: first,
      user: publicUser(currentUser(req))
    });
  });

  router.get('/api/auth/me', (req, res) => {
    const user = requireUser(req);
    json(res, 200, { user: publicUser(user) });
  });

  router.post('/api/auth/signup', async (req, res) => {
    assertRateLimit(`signup:${clientIp(req)}`, { max: 5, windowMs: 600000 });

    const { email, password, name, invite } = await readJson(req);
    const first = countUsers() === 0;

    if (!first) {
      if (!CFG.allowSignup) throw forbidden('Pendaftaran ditutup di server ini');
      if (CFG.inviteCode && String(invite || '') !== CFG.inviteCode) {
        throw badRequest('Kode undangan salah');
      }
    }

    const user = await createUser({ email, password, name });
    const { token } = createSession(user.id);
    json(res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, req) });
  });

  router.post('/api/auth/login', async (req, res) => {
    const ip = clientIp(req);
    assertRateLimit(`login:${ip}`, { max: 10, windowMs: 300000 });

    const { email, password } = await readJson(req);
    const user = findUserByEmail(email);

    // Verifikasi tetap dijalankan walau pengguna tidak ada, supaya waktu jawaban
    // tidak membocorkan email mana yang terdaftar.
    const ok = await verifyPassword(password || '', user?.password_hash || 'scrypt$1$1$1$AA==$AA==');
    if (!user || !ok) throw unauthorized('Email atau kata sandi salah');

    const { token } = createSession(user.id);
    json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token, req) });
  });

  router.post('/api/auth/logout', (req, res) => {
    destroySession(parseCookies(req)[SESSION_COOKIE]);
    json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(req) });
  });

  /* ----------------------------------------------------------- token CLI */

  router.get('/api/auth/cli-tokens', (req, res) => {
    const user = requireUser(req);
    json(res, 200, { tokens: listCliTokens(user.id) });
  });

  router.post('/api/auth/cli-tokens', async (req, res) => {
    const user = requireUser(req);
    const { name } = await readJson(req);
    const token = createCliToken(user.id, name || 'CLI');
    // Nilai token hanya dikembalikan sekali di sini; server cuma menyimpan hash-nya.
    json(res, 201, { token, tokens: listCliTokens(user.id) });
  });

  router.del('/api/auth/cli-tokens/:id', (req, res, { params }) => {
    const user = requireUser(req);
    if (!revokeCliToken(user.id, params.id)) throw badRequest('Token tidak ditemukan');
    json(res, 200, { ok: true, tokens: listCliTokens(user.id) });
  });
}
