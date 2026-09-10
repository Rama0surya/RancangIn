// Titik masuk server. Menyajikan API dan hasil build frontend dari satu proses,
// satu port — supaya deploy di server pribadi cuma butuh satu container.

import './lib/quiet.js';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CFG, ROOT, assertConfig } from './config.js';
import { closeDb } from './db.js';
import { createRouter } from './lib/router.js';
import { json, text, sendError, assertSameOrigin, HttpError } from './lib/http.js';
import { warmUp, tierReport, catalogInfo } from './llm/router.js';
import { markInterruptedRuns } from './pipeline/jobs.js';
import { register as registerAuth } from './routes/auth.js';
import { register as registerPlans } from './routes/plans.js';
import { register as registerBoard } from './routes/board.js';
import { register as registerChat } from './routes/chat.js';
import { register as registerInterview } from './routes/interview.js';
import { register as registerSystem } from './routes/system.js';

assertConfig();

/* --------------------------------------------------------------- rute API */

const router = createRouter();
registerAuth(router);
registerPlans(router);
registerBoard(router);
registerChat(router);
registerInterview(router);
registerSystem(router);

/* ------------------------------------------------------------ berkas statis */

const WEB_DIR = path.join(ROOT, 'web', 'dist');
const hasBuild = fs.existsSync(path.join(WEB_DIR, 'index.html'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  // Peramban menolak manifest yang dilayani sebagai octet-stream, dan
  // 'X-Content-Type-Options: nosniff' di bawah membuatnya tidak bisa menebak.
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json'
};

const NO_BUILD_PAGE = `<!doctype html><meta charset="utf-8">
<title>Rancang — frontend belum dibangun</title>
<style>body{font:15px/1.6 system-ui,sans-serif;max-width:38rem;margin:12vh auto;padding:0 1.5rem;color:#0f1a21}
code{background:#eef2f4;padding:.15em .4em;border-radius:4px}</style>
<h1>Frontend belum dibangun</h1>
<p>API sudah jalan, tapi <code>web/dist</code> belum ada. Jalankan:</p>
<pre><code>cd web &amp;&amp; npm install &amp;&amp; npm run build</code></pre>
<p>Saat pengembangan, jalankan <code>npm run dev</code> di folder <code>web</code>
dan buka port Vite — permintaan <code>/api</code> diteruskan ke sini.</p>
<p>Cek kesehatan: <a href="/api/health">/api/health</a></p>`;

async function serveStatic(req, res, pathname) {
  if (!hasBuild) {
    return text(res, 200, NO_BUILD_PAGE, { 'Content-Type': 'text/html; charset=utf-8' });
  }

  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(WEB_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));

  // Jangan pernah keluar dari folder build.
  if (!file.startsWith(WEB_DIR)) throw new HttpError(403, 'Terlarang');

  try {
    const data = await fsp.readFile(file);
    const ext = path.extname(file);
    // Nama berkas di /assets sudah mengandung hash isi, jadi aman di-cache lama.
    const cache = file.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(data);
  } catch {
    // SPA: rute sisi klien dikembalikan ke index.html, tapi berkas yang jelas
    // punya ekstensi tetap dijawab 404 supaya kesalahan aset tidak tersamar.
    if (path.extname(pathname)) return text(res, 404, 'Tidak ditemukan');
    const shell = await fsp.readFile(path.join(WEB_DIR, 'index.html'));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': shell.length,
      'Cache-Control': 'no-cache'
    });
    res.end(shell);
  }
}

/* ------------------------------------------------------------------ server */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (!url.pathname.startsWith('/api/')) return await serveStatic(req, res, url.pathname);

    assertSameOrigin(req);

    const hit = router.match(req.method, url.pathname);
    if (!hit) return json(res, 404, { error: 'Rute tidak ditemukan' });
    if (hit.methodMismatch) return json(res, 405, { error: `Metode ${req.method} tidak didukung di sini` });

    await hit.handler(req, res, { params: hit.params, url });
  } catch (err) {
    sendError(res, err);
  }
});

// SSE panjang tidak boleh diputus timeout bawaan Node.
server.requestTimeout = 0;
server.headersTimeout = 65000;
server.keepAliveTimeout = 61000;

/* --------------------------------------------------------------- shutdown */

let closing = false;

async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n[server] ${signal} diterima, menutup…`);

  const force = setTimeout(() => {
    console.error('[server] koneksi tidak selesai dalam 10 detik, dipaksa tutup');
    closeDb();
    process.exit(1);
  }, 10000);
  force.unref?.();

  server.closeIdleConnections?.();
  await new Promise((resolve) => server.close(resolve));

  // Checkpoint WAL di sini: tanpa ini `docker compose down` bisa meninggalkan
  // berkas -wal menggantung di volume.
  closeDb();
  clearTimeout(force);
  console.log('[server] selesai');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => console.error('[server] promise tidak tertangani:', err));

/* ------------------------------------------------------------------- boot */

server.listen(CFG.port, CFG.host, async () => {
  console.log(`\nRancang siap di http://${CFG.host}:${CFG.port}`);
  console.log(`  mode     : ${CFG.env}`);
  console.log(`  gateway  : ${CFG.baseUrl}`);
  console.log(`  database : ${CFG.dbPath}`);
  console.log(`  frontend : ${hasBuild ? 'web/dist' : 'BELUM DIBANGUN (jalankan: cd web && npm run build)'}`);

  for (const p of CFG.problems) console.warn(`  ! ${p}`);
  for (const w of CFG.warnings) console.warn(`  ~ ${w}`);

  // Tahap berjalan hidup di memori. Proses yang mati di tengah generate
  // meninggalkan baris bertanda 'running' yang tidak akan pernah selesai.
  markInterruptedRuns();

  await warmUp();
  const cat = catalogInfo();
  console.log(`  model    : ${cat.loaded ? `${cat.size} tersedia` : `katalog gagal dibaca (${cat.error})`}`);
  for (const [tier, models] of Object.entries(tierReport({ raw: true }))) {
    const ready = models.filter((m) => m.inCatalog !== false && !m.cooling);
    console.log(`      ${tier.padEnd(9)} ${ready.length}/${models.length} siap — utama: ${ready[0]?.model || 'tidak ada'}`);
  }
  console.log('');
});
