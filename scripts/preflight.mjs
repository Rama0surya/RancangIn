#!/usr/bin/env node
// Pemeriksaan sebelum terbang. Dirancang untuk dijalankan DARI DALAM container:
//
//   docker compose exec app node scripts/preflight.mjs
//
// Yang diperiksa: versi Node, node:sqlite, izin tulis DATA_DIR, jangkauan
// jaringan ke gateway model, katalog model, dan kesiapan tiap tier.
// Keluar dengan kode 1 kalau ada yang menghalangi aplikasi berjalan.

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';

let fatal = 0;
let warn = 0;

const ok = (m, d) => console.log(`  \x1b[32mok\x1b[0m    ${m}${d ? `  \x1b[2m${d}\x1b[0m` : ''}`);
const bad = (m, d) => {
  fatal++;
  console.log(`  \x1b[31mGAGAL\x1b[0m ${m}${d ? `  ${d}` : ''}`);
};
const note = (m, d) => {
  warn++;
  console.log(`  \x1b[33mcatat\x1b[0m ${m}${d ? `  ${d}` : ''}`);
};
const head = (m) => console.log(`\n\x1b[1m${m}\x1b[0m`);

/* --------------------------------------------------------------- runtime */

head('runtime');

const major = Number(process.versions.node.split('.')[0]);
if (major >= 24) ok(`Node ${process.versions.node}`);
else bad(`Node ${process.versions.node} terlalu lama`, 'butuh Node 24+ karena node:sqlite tanpa flag');

try {
  const { DatabaseSync } = await import('node:sqlite');
  const probe = new DatabaseSync(':memory:');
  probe.exec('CREATE TABLE t(x)');
  probe.exec('PRAGMA journal_mode = WAL');
  probe.close();
  ok('node:sqlite tersedia', 'WAL aktif');
} catch (err) {
  bad('node:sqlite tidak bisa dipakai', err.message);
}

/* ------------------------------------------------------------ konfigurasi */

head('konfigurasi');

const { CFG } = await import('../server/config.js');

ok('DATA_DIR', CFG.dataDir);
try {
  fs.mkdirSync(CFG.dataDir, { recursive: true });
  const probe = path.join(CFG.dataDir, '.write-probe');
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
  ok('DATA_DIR bisa ditulis');
} catch (err) {
  bad('DATA_DIR tidak bisa ditulis', err.message);
}

if (CFG.apiKey) ok('LLM_API_KEY terisi', `${CFG.apiKey.slice(0, 10)}…`);
else bad('LLM_API_KEY kosong', 'semua pemanggilan model akan gagal');

if (CFG.production && CFG.host !== '0.0.0.0') {
  note(`HOST=${CFG.host} di mode production`, 'di container gunakan 0.0.0.0');
} else {
  ok(`HOST=${CFG.host}`, `PORT=${CFG.port}`);
}

for (const p of CFG.problems) note('konfigurasi', p);

/* ---------------------------------------------------------------- jaringan */

head('jangkauan jaringan ke gateway model');

const gateway = new URL(CFG.baseUrl);
const port = Number(gateway.port) || (gateway.protocol === 'https:' ? 443 : 80);
const isTailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(gateway.hostname);

if (isTailnet) {
  console.log(`  \x1b[2malamat ${gateway.hostname} berada di rentang Tailscale (100.64.0.0/10)\x1b[0m`);
}

const reachable = await new Promise((resolve) => {
  const socket = net.connect({ host: gateway.hostname, port, timeout: 8000 });
  socket.on('connect', () => {
    socket.destroy();
    resolve(true);
  });
  socket.on('error', () => resolve(false));
  socket.on('timeout', () => {
    socket.destroy();
    resolve(false);
  });
});

if (reachable) {
  ok(`TCP ${gateway.hostname}:${port} terjangkau`);
} else {
  bad(`TCP ${gateway.hostname}:${port} TIDAK terjangkau`);
  if (isTailnet) {
    console.log('');
    console.log('        Alamat ini ada di jaringan Tailscale. Dari dalam container, trafik ke');
    console.log('        100.64.0.0/10 keluar lewat tabel routing host — jadi ini hanya jalan');
    console.log('        kalau host Ubuntu-nya sendiri sudah tergabung di tailnet yang sama.');
    console.log('');
    console.log('        Periksa di host:   tailscale status && ping -c1 ' + gateway.hostname);
    console.log('        Kalau host sudah tergabung tapi container tetap gagal, pilih salah satu:');
    console.log('          1. docker-compose.yml -> network_mode: host  (hapus blok ports)');
    console.log('          2. jalankan sidecar Tailscale dan bagikan jaringannya ke container ini');
  }
}

/* ------------------------------------------------------------------ model */

if (reachable && CFG.apiKey) {
  head('katalog dan kesiapan model');

  const { warmUp, catalogInfo, tierReport } = await import('../server/llm/router.js');
  await warmUp();

  const cat = catalogInfo();
  if (cat.loaded) ok(`${cat.size} model terbaca dari gateway`);
  else bad('katalog model gagal diambil', cat.error);

  for (const [tier, models] of Object.entries(tierReport())) {
    const ready = models.filter((m) => m.inCatalog !== false && !m.cooling);
    const missing = models.filter((m) => m.inCatalog === false);

    if (ready.length) ok(`tier ${tier.padEnd(9)} ${ready.length}/${models.length} siap`, `utama: ${ready[0].model}`);
    else bad(`tier ${tier} tidak punya model siap pakai`, models.map((m) => m.model).join(', '));

    if (missing.length) note(`  tidak ada di katalog`, missing.map((m) => m.model).join(', '));
  }

  const { closeDb } = await import('../server/db.js');
  closeDb();
}

/* ----------------------------------------------------------------- hasil */

console.log('');
if (fatal) {
  console.log(`\x1b[31m${fatal} masalah menghalangi aplikasi berjalan\x1b[0m${warn ? ` · ${warn} catatan` : ''}\n`);
  process.exit(1);
}
console.log(`\x1b[32mSemua pemeriksaan lolos\x1b[0m${warn ? ` · ${warn} catatan` : ''}\n`);
