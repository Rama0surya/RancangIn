#!/usr/bin/env node
// Membangkitkan seluruh berkas lambang dari satu sumber bentuk:
// web/src/components/logo-shape.js — berkas yang sama yang dipakai komponen React.
//
//   node scripts/make-icons.mjs                 tulis favicon.svg + PNG
//   node scripts/make-icons.mjs <dirPratinjau>  plus pratinjau ukuran kecil
//
// Yang dihasilkan:
//   web/public/favicon.svg   dipakai peramban desktop; warnanya dibalik sendiri
//                            mengikuti prefers-color-scheme
//   web/public/icon-180.png  layar utama iOS
//   web/public/icon-512.png  Android / PWA, mark disusutkan ke zona aman maskable
//
// Kenapa PNG dibuat lewat Chrome, bukan pustaka gambar: proyek ini tidak punya
// satu pun dependensi npm di sisi server, dan tidak ada alasan menambahnya untuk
// dua berkas yang jarang berubah. Polanya sama dengan scripts/lib/sweep.mjs.
// Hasilnya ikut disimpan ke repo, jadi build Docker sama sekali tidak butuh Chrome.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VIEWBOX, stepRects } from '../web/src/components/logo-shape.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'web', 'public');
const PREVIEW_DIR = process.argv[2] || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Palet diambil dari token di web/src/index.css. Kalau paletnya diganti di sana,
// ganti juga di sini lalu jalankan ulang skrip ini.
const INK_LIGHT = '#0f1626';
const INK_DARK = '#e9eefa';
const ACCENT_LIGHT = '#9a6400';
const ACCENT_DARK = '#e8a838';
const GROUND_DARK = '#0c1220';

/**
 * @param {object} o
 * @param {number} o.inset penyusutan mark dalam persen kanvas. Android memotong
 *                         tepi ikon maskable, jadi versi 512 diberi ruang aman.
 */
const markSvg = ({ step, accent, inset = 0 }) => {
  const pad = (VIEWBOX * inset) / 100;
  const view = `${-pad} ${-pad} ${VIEWBOX + pad * 2} ${VIEWBOX + pad * 2}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" width="100%" height="100%">${stepRects({ step, accent })}</svg>`;
};

/* ------------------------------------------------------------ favicon.svg */

// Aksen emas #e8a838 hanya berkontras 1,9:1 di atas putih, jadi di tema terang
// dipakai #9a6400 — pasangan yang sama dengan yang dipakai aplikasinya.
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEWBOX} ${VIEWBOX}">
  <!-- DIBANGKITKAN oleh scripts/make-icons.mjs dari web/src/components/logo-shape.js.
       Jangan disunting tangan: jalankan ulang skripnya. -->
  <style>
    .step { fill: ${INK_LIGHT}; }
    .accent { fill: ${ACCENT_LIGHT}; }
    @media (prefers-color-scheme: dark) {
      .step { fill: ${INK_DARK}; }
      .accent { fill: ${ACCENT_DARK}; }
    }
  </style>
  ${stepRects({ step: 'CLASS_STEP', accent: 'CLASS_ACCENT' })
    .replaceAll('fill="CLASS_STEP"', 'class="step"')
    .replaceAll('fill="CLASS_ACCENT"', 'class="accent"')}
</svg>
`;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'favicon.svg'), faviconSvg, 'utf8');
console.log(`\nfavicon.svg   ${faviconSvg.length} B`);

/* ---------------------------------------------------------------- chrome */

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

const chromePath = CHROME_CANDIDATES.find((p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
});

if (!chromePath) {
  console.error('\nChrome tidak ditemukan — PNG dilewati. Setel CHROME_PATH kalau perlu.');
  console.error('favicon.svg sudah ditulis, dan PNG yang ada di web/public/ tidak dihapus.\n');
  process.exit(0);
}

const port = 9800 + Math.floor(Math.random() * 150);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-'));

const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank'
  ],
  { stdio: 'ignore' }
);

async function endpoint() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return (await r.json()).webSocketDebuggerUrl;
    } catch {
      /* belum siap */
    }
    await sleep(250);
  }
  throw new Error('Chrome tidak membuka port debugging');
}

const ws = new WebSocket(await endpoint());
await new Promise((r) => (ws.onopen = r));

let seq = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (!m.id || !pending.has(m.id)) return;
  const { resolve, reject } = pending.get(m.id);
  pending.delete(m.id);
  m.error ? reject(new Error(m.error.message)) : resolve(m.result);
};

const send = (method, params = {}, sid) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
  });

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);

/** Render lambang pada ukuran persis lalu simpan PNG-nya. */
async function render(file, px, { background, step, accent, inset = 0 }) {
  await send(
    'Emulation.setDeviceMetricsOverride',
    { width: px, height: px, deviceScaleFactor: 1, mobile: false },
    sessionId
  );
  // Latar bawaan peramban harus dibuat tembus, kalau tidak PNG-nya berlatar putih.
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, sessionId);

  const html = `<!doctype html><meta charset="utf-8">
<style>
  html,body{margin:0;padding:0;background:${background || 'transparent'};}
  body{width:${px}px;height:${px}px;}
  svg{display:block;width:${px}px;height:${px}px;}
</style>
${markSvg({ step, accent, inset })}`;

  await send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html) }, sessionId);
  await sleep(220);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return fs.statSync(file).size;
}

/* ---------------------------------------------------------------- tulis */

const APP_ICON = { background: GROUND_DARK, step: INK_DARK, accent: ACCENT_DARK };

console.log('\nikon aplikasi');
for (const [name, px, inset] of [
  ['icon-180.png', 180, 0],
  ['icon-512.png', 512, 6]
]) {
  const bytes = await render(path.join(OUT, name), px, { ...APP_ICON, inset });
  console.log(`  ${name.padEnd(14)} ${px}x${px}  ${(bytes / 1024).toFixed(1)} kB`);
}

if (PREVIEW_DIR) {
  console.log('\npratinjau ukuran sebenarnya (untuk diperiksa mata, bukan untuk repo)');
  for (const px of [16, 32, 64]) {
    for (const [tema, warna] of [
      ['gelap', { background: GROUND_DARK, step: INK_DARK, accent: ACCENT_DARK }],
      ['terang', { background: '#ffffff', step: INK_LIGHT, accent: ACCENT_LIGHT }]
    ]) {
      await render(path.join(PREVIEW_DIR, `pratinjau-${tema}-${px}.png`), px, warna);
    }
    console.log(`  ${px}px  gelap + terang`);
  }
}

ws.close();
chrome.kill();
try {
  fs.rmSync(profile, { recursive: true, force: true });
} catch {
  /* profil sementara, biarkan kalau terkunci */
}
console.log('');
