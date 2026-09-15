// Membuka setiap halaman aplikasi di Chrome headless lewat DevTools Protocol,
// lalu melaporkan exception, error konsol, layar kosong, gulir mendatar, dan
// target klik yang terlalu kecil.
//
// Tanpa dependensi npm: Chrome dikendalikan lewat WebSocket bawaan Node.
// Kalau Chrome tidak ada di mesin ini, fungsinya mengembalikan daftar kosong
// dengan satu catatan — bukan error, karena server produksi memang biasanya
// tidak memasang peramban.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

const findChrome = () => CANDIDATES.find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIN_TAP = 28; // piksel; kontrol utama dijaga 32px lewat kelas .btn

export async function sweep({ base, email, password }) {
  const chromePath = findChrome();
  if (!chromePath) return [{ name: 'Chrome tidak ditemukan', problems: [], skipped: true }];

  /* -------------------------------------------------- sesi lewat API dulu */

  let cookie = '';
  if (email && password) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-rancang-client': 'ui-check' },
      body: JSON.stringify({ email, password })
    });
    for (const c of res.headers.getSetCookie?.() || []) {
      if (c.startsWith('rancang_session=')) cookie = c.split(';')[0];
    }
  }

  let planId = '';
  if (cookie) {
    const r = await fetch(`${base}/api/plans`, { headers: { cookie, 'x-rancang-client': 'ui-check' } });
    if (r.ok) planId = (await r.json()).plans?.[0]?.id || '';
  }

  /* ------------------------------------------------------------- browser */

  const port = 9300 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rancang-ui-'));

  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--window-size=1440,960',
      'about:blank'
    ],
    { stdio: 'ignore' }
  );

  const cleanup = () => {
    chrome.kill();
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* profil sementara, biarkan kalau terkunci */
    }
  };

  try {
    let wsUrl = '';
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (r.ok) wsUrl = (await r.json()).webSocketDebuggerUrl;
      } catch {
        /* belum siap */
      }
      if (!wsUrl) await sleep(250);
    }
    if (!wsUrl) return [{ name: 'Chrome tidak membuka port debugging', problems: ['timeout'] }];

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });

    let seq = 0;
    const pending = new Map();
    let consoleErrors = [];
    let pageErrors = [];

    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(m.error.message)) : resolve(m.result);
        return;
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 120));
      }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        pageErrors.push((d.exception?.description || d.text || '').slice(0, 120));
      }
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
    await send('Runtime.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);

    if (cookie) {
      const [name, value] = cookie.split('=');
      await send('Network.setCookie', { name, value, domain: new URL(base).hostname, path: '/' }, sessionId);
    }

    const pages = [
      ['beranda', '/'],
      ['plan baru', '/plan'],
      ['setelan', '/settings'],
      ['hubungkan CLI', '/cli-auth'],
      ['rute tak dikenal', '/tidak-ada-halaman-ini']
    ];
    if (planId) {
      for (const v of ['tahap', 'prd', 'task', 'roadmap', 'wiki', 'konteks', 'chat']) {
        pages.push([`plan: ${v}`, `/plans/${planId}/${v}`]);
      }
    }

    const results = [];

    for (const [name, url] of pages) {
      consoleErrors = [];
      pageErrors = [];

      await send('Page.navigate', { url: `${base}${url}` }, sessionId);
      await sleep(2500);

      const raw = await send(
        'Runtime.evaluate',
        {
          expression: `JSON.stringify({
            len: (document.body.innerText || '').trim().length,
            root: document.getElementById('root')?.childElementCount ?? 0,
            scrollX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
            tiny: [...document.querySelectorAll('button, a, summary')]
              .filter(el => {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) return false;
                // offsetHeight, BUKAN getBoundingClientRect().height.
                //
                // Keduanya sama untuk hampir semua elemen, dan berbeda tepat di
                // tempat yang penting: isi kanvas pan/zoom. React Flow menskalakan
                // seluruh viewport-nya lewat CSS transform, jadi tombol setinggi
                // 28px terukur 22px pada zoom 0,8 — dan tidak ada nilai CSS apa pun
                // yang bisa membuatnya lolos, karena pengguna sendiri yang mengatur
                // zoom-nya. offsetHeight mengukur tinggi TATA LETAK, yang memang
                // yang dimaksud aturan ini: "apakah kontrolnya dibuat cukup besar",
                // bukan "seberapa besar ia kebetulan tampak pada zoom saat ini".
                return el.offsetHeight > 0 && el.offsetHeight < ${MIN_TAP};
              })
              .map(el => (el.innerText || el.getAttribute('aria-label') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 28))
          })`,
          returnByValue: true
        },
        sessionId
      );

      const d = JSON.parse(raw.result.value);
      const problems = [];
      if (d.root === 0) problems.push('React tidak me-render apa pun');
      if (d.len < 20) problems.push(`halaman nyaris kosong (${d.len} karakter)`);
      if (d.scrollX) problems.push('halaman menggulir mendatar');
      if (pageErrors.length) problems.push(`exception: ${pageErrors[0]}`);
      if (consoleErrors.length) problems.push(`konsol: ${consoleErrors[0]}`);
      if (d.tiny.length) problems.push(`target klik < ${MIN_TAP}px: ${d.tiny.join(', ')}`);

      results.push({ name, problems });
    }

    ws.close();
    return results;
  } finally {
    cleanup();
  }
}
