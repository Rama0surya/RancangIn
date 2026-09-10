#!/usr/bin/env node
// CLI Rancang. Tanpa dependensi npm — hanya Node built-in.
//
// Dua berkas konfigurasi:
//   ~/.rancang/config.json   alamat server dan token (dibuat oleh `rancang login`)
//   .rancang.json            plan yang terikat ke repo ini (dibuat oleh `rancang pull`)
//
// Token tidak pernah lewat argumen terminal, jadi tidak tercatat di riwayat shell.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const HOME_DIR = path.join(os.homedir(), '.rancang');
const HOME_CFG = path.join(HOME_DIR, 'config.json');
const REPO_CFG = '.rancang.json';

const C = process.stdout.isTTY
  ? {
      dim: (s) => `\x1b[2m${s}\x1b[0m`,
      bold: (s) => `\x1b[1m${s}\x1b[0m`,
      green: (s) => `\x1b[32m${s}\x1b[0m`,
      yellow: (s) => `\x1b[33m${s}\x1b[0m`,
      red: (s) => `\x1b[31m${s}\x1b[0m`,
      cyan: (s) => `\x1b[36m${s}\x1b[0m`
    }
  : new Proxy({}, { get: () => (s) => s });

const die = (msg) => {
  console.error(`${C.red('galat')} ${msg}`);
  process.exit(1);
};

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

function saveHome(cfg) {
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.writeFileSync(HOME_CFG, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

/* ------------------------------------------------------------- argumen */

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

/* ----------------------------------------------------------- panggilan */

function config() {
  const home = readJson(HOME_CFG) || {};
  const url = (process.env.RANCANG_URL || home.url || '').replace(/\/+$/, '');
  const token = process.env.RANCANG_TOKEN || home.token || '';
  return { url, token };
}

async function call(method, apiPath, body, { auth = true } = {}) {
  const { url, token } = config();
  if (!url) die('Server belum diatur. Jalankan: rancang login --url http://alamat-server');
  if (auth && !token) die('Belum masuk. Jalankan: rancang login');

  let res;
  try {
    res = await fetch(`${url}${apiPath}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-rancang-client': 'cli',
        ...(auth && token ? { authorization: `Bearer ${token}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (err) {
    die(`Tidak bisa menghubungi ${url} — ${err.message}`);
  }

  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }

  if (res.status === 401) die('Token ditolak. Jalankan ulang: rancang login');
  if (!res.ok) die(data?.error || `HTTP ${res.status}`);
  return data;
}

/** Plan yang terikat ke folder kerja saat ini. */
function repoPlan(flags) {
  if (flags.plan) return flags.plan;
  const local = readJson(REPO_CFG);
  if (local?.planId) return local.planId;
  die('Belum ada plan di folder ini. Jalankan: rancang pull <planId>');
}

/* ------------------------------------------------------------ perintah */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmdLogin(flags) {
  const home = readJson(HOME_CFG) || {};
  const url = String(flags.url || process.env.RANCANG_URL || home.url || '').replace(/\/+$/, '');
  if (!url) die('Alamat server belum diberikan. Contoh: rancang login --url https://rancang.domainku.com');

  saveHome({ ...home, url });

  const device = await call('POST', '/api/cli/device', {}, { auth: false });

  console.log(`\n  Buka  ${C.cyan(device.verifyUrl || `${url}/cli-auth`)}`);
  console.log(`  Kode  ${C.bold(device.userCode)}\n`);
  console.log(C.dim('  Menunggu persetujuan…'));

  const deadline = Date.now() + device.expiresInSeconds * 1000;
  while (Date.now() < deadline) {
    await sleep((device.intervalSeconds || 3) * 1000);
    const poll = await call('POST', '/api/cli/poll', { deviceCode: device.deviceCode }, { auth: false });
    if (poll.status === 'disetujui') {
      saveHome({ url, token: poll.token });
      console.log(`\n  ${C.green('Tersambung.')} Token disimpan di ${C.dim(HOME_CFG)}\n`);
      return;
    }
  }
  die('Kode kedaluwarsa sebelum disetujui.');
}

function cmdLogout() {
  const home = readJson(HOME_CFG) || {};
  saveHome({ url: home.url });
  console.log('Token dihapus. Alamat server tetap disimpan.');
}

async function cmdPlans() {
  const { plans } = await call('GET', '/api/cli/plans');
  if (!plans.length) return console.log('Belum ada plan.');

  console.log('');
  for (const p of plans) {
    const bar = p.task_count ? `${p.task_done}/${p.task_count} task` : 'belum ada task';
    console.log(`  ${C.bold(p.id.padEnd(16))} ${p.name}`);
    console.log(`  ${' '.repeat(16)} ${C.dim(`${p.workspace} · ${bar}`)}`);
  }
  console.log('');
}

async function cmdPull(rest, flags) {
  const planId = rest[0] || readJson(REPO_CFG)?.planId;
  if (!planId) die('Sebutkan plan-nya: rancang pull <planId>   (lihat daftarnya: rancang plans)');

  const dir = path.resolve(flags.dir || '.');
  const plan = await call('GET', `/api/plans/${planId}`);
  const docs = plan.plan?.docs || [];

  let written = 0;
  for (const d of docs) {
    const doc = await call('GET', `/api/plans/${planId}/doc?path=${encodeURIComponent(d.path)}`);
    if (!doc.content.trim()) continue;
    const target = path.join(dir, d.path);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, doc.content, 'utf8');
    console.log(`  ${C.green('tulis')} ${d.path}`);
    written++;
  }

  if (!written) die('Plan ini belum punya dokumen. Jalankan tahapnya dulu di aplikasi.');

  await fsp.writeFile(
    path.join(dir, REPO_CFG),
    JSON.stringify({ planId, name: plan.plan.name, url: config().url }, null, 2) + '\n',
    'utf8'
  );

  console.log(`\n  ${written} dokumen ditulis. Plan "${plan.plan.name}" terikat ke folder ini.`);
  console.log(C.dim('  Lanjut: rancang tasks\n'));
}

const STATUS_MARK = {
  todo: C.dim('·'),
  doing: C.yellow('▸'),
  done: C.green('✓'),
  failed: C.red('✗')
};

async function cmdTasks(flags) {
  const planId = repoPlan(flags);
  const { tasks, counts } = await call('GET', `/api/plan/tasks/list?planId=${planId}`);
  const filtered = flags.status ? tasks.filter((t) => t.status === flags.status) : tasks;

  if (!filtered.length) return console.log('Tidak ada task yang cocok.');

  console.log('');
  for (const t of filtered) {
    console.log(`  ${STATUS_MARK[t.status]} ${C.bold(t.code)}  ${t.title}`);
    if (flags.verbose || flags.v) {
      if (t.deps.length) console.log(`      ${C.dim(`butuh: ${t.deps.join(', ')}`)}`);
      for (const a of t.acceptance) console.log(`      ${C.dim(`- ${a}`)}`);
    }
  }
  console.log(
    `\n  ${C.dim(`${counts.done} selesai · ${counts.doing} dikerjakan · ${counts.failed} gagal · ${counts.total} total`)}\n`
  );
}

async function cmdStatus(rest, flags, status) {
  const planId = repoPlan(flags);
  const code = (rest[0] || '').toUpperCase();
  if (!code) die(`Sebutkan kode task-nya, misalnya: rancang ${status === 'doing' ? 'start' : status} T-01`);

  const { task, counts } = await call('POST', '/api/plan/tasks/status-by-code', {
    planId,
    code,
    status,
    note: flags.note || ''
  });

  const label = { doing: 'dikerjakan', done: 'selesai', failed: 'gagal', todo: 'dikembalikan ke belum' }[status];
  console.log(`  ${STATUS_MARK[status]} ${C.bold(task.code)} ${label} — ${task.title}`);
  console.log(C.dim(`  ${counts.done}/${counts.total} task selesai`));
}

async function cmdShow(rest, flags) {
  const planId = repoPlan(flags);
  const code = (rest[0] || '').toUpperCase();
  if (!code) die('Sebutkan kode task-nya, misalnya: rancang show T-01');

  const { tasks } = await call('GET', `/api/plan/tasks/list?planId=${planId}`);
  const task = tasks.find((t) => t.code === code);
  if (!task) die(`Task ${code} tidak ada di plan ini.`);

  console.log(`\n  ${C.bold(`${task.code} — ${task.title}`)}`);
  console.log(`  ${C.dim(`status: ${task.status}`)}\n`);
  if (task.description) console.log(`  ${task.description}\n`);
  if (task.files.length) {
    console.log(`  ${C.bold('File yang disentuh')}`);
    for (const f of task.files) console.log(`    ${f}`);
    console.log('');
  }
  if (task.deps.length) console.log(`  ${C.bold('Bergantung pada')}  ${task.deps.join(', ')}\n`);
  if (task.read?.length) {
    console.log(`  ${C.bold('Baca')}`);
    for (const r of task.read) console.log(`    ${r}`);
    console.log('');
  }
  if (task.verify) console.log(`  ${C.bold('Verifikasi')}  ${task.verify}\n`);
  if (task.acceptance.length) {
    console.log(`  ${C.bold('Acceptance criteria')}`);
    for (const a of task.acceptance) console.log(`    - ${a}`);
    console.log('');
  }
}

/**
 * Cetak prompt siap tempel untuk satu task.
 *
 * Sengaja hanya memuat kontrak + blok task itu sendiri. Prompt pembuka versi lama
 * menyuruh agent membaca seluruh docs/ — terukur sekitar 30 ribu token per task, yang
 * pada model bercontext 32k menghabiskan 94% jendela sebelum satu baris kode dibaca.
 */
function cetakPrompt(task, planName) {
  const baca = task.read?.length
    ? task.read.map((r) => `- ${r}`).join('\n')
    : '- (tidak ada; kontrak di docs/07-lock.md sudah cukup)';

  console.log(`
Baca docs/07-lock.md lebih dulu. Itu kontrak proyek ini: perintah, versi, variabel
lingkungan, nama tabel dan kolom, serta daftar endpoint. Isinya final.

Proyek: ${planName || '(tanpa nama)'}

Kerjakan HANYA ${task.code}.

## ${task.code} — ${task.title}

${task.description || ''}

Bagian dokumen yang perlu dibaca untuk task ini — tidak perlu membaca yang lain:
${baca}

File yang disentuh:
${task.files?.length ? task.files.map((f) => `- ${f}`).join('\n') : '- (belum disebut)'}

Acceptance criteria:
${task.acceptance?.length ? task.acceptance.map((a) => `- ${a}`).join('\n') : '- (belum disebut)'}

Verifikasi: ${task.verify || '(belum disebut — tanyakan sebelum menyatakan selesai)'}

Aturan:
- Jangan sentuh task lain.
- Nama tabel, kolom, dan endpoint di docs/07-lock.md final. Jangan diubah.
- Jalankan perintah Verifikasi di atas dan tunjukkan keluarannya.
- Kalau ada yang bertuliskan BELUM DIPUTUSKAN dan task ini membutuhkannya, BERHENTI
  dan tanyakan. Jangan menebak.
- Terakhir, satu commit. Lalu tandai selesai dengan: rancang done ${task.code}
`);
}

async function cmdPrompt(rest, flags) {
  const planId = repoPlan(flags);
  const code = (rest[0] || '').toUpperCase();
  if (!code) die('Sebutkan kode task-nya, misalnya: rancang prompt T-01');

  const { tasks } = await call('GET', `/api/plan/tasks/list?planId=${planId}`);
  const task = tasks.find((t) => t.code === code);
  if (!task) die(`Task ${code} tidak ada di plan ini.`);
  cetakPrompt(task, readJson(REPO_CFG)?.name);
}

/**
 * Task pertama yang siap dikerjakan: masih todo, dan seluruh dependensinya selesai.
 * Inilah yang menggantikan kebiasaan menyunting "T-01" di prompt pembuka dengan tangan.
 */
async function cmdNext(_rest, flags) {
  const planId = repoPlan(flags);
  const { tasks } = await call('GET', `/api/plan/tasks/list?planId=${planId}`);
  const status = new Map(tasks.map((t) => [t.code, t.status]));

  const siap = tasks.filter(
    (t) => t.status === 'todo' && (t.deps || []).every((d) => status.get(d) === 'done')
  );

  if (!siap.length) {
    const sisa = tasks.filter((t) => t.status === 'todo');
    if (!sisa.length) return console.log(`\n  ${C.green('Semua task selesai.')}\n`);
    console.log(`\n  ${C.bold('Tidak ada task yang siap dikerjakan.')}`);
    console.log(`  ${sisa.length} task masih todo, tapi semuanya menunggu task lain:\n`);
    for (const t of sisa.slice(0, 5)) {
      const blokir = (t.deps || []).filter((d) => status.get(d) !== 'done');
      console.log(`    ${t.code} menunggu ${blokir.join(', ') || '(dependensi tidak dikenal)'}`);
    }
    console.log('');
    return;
  }

  cetakPrompt(siap[0], readJson(REPO_CFG)?.name);
}

function cmdWhoami() {
  const { url, token } = config();
  const local = readJson(REPO_CFG);
  console.log(`  server : ${url || C.dim('(belum diatur)')}`);
  console.log(`  token  : ${token ? C.green('ada') : C.red('belum ada')}`);
  console.log(`  plan   : ${local?.planId ? `${local.planId} (${local.name})` : C.dim('(folder ini belum terikat)')}`);
}

const HELP = `
${C.bold('rancang')} — jembatan antara plan dan repo kamu

  ${C.bold('rancang login')} --url <alamat>   sambungkan CLI ke server (alur kode perangkat)
  ${C.bold('rancang logout')}                 hapus token dari perangkat ini
  ${C.bold('rancang whoami')}                 tampilkan server, token, dan plan folder ini

  ${C.bold('rancang plans')}                  daftar plan yang bisa kamu akses
  ${C.bold('rancang pull')} <planId>          tulis docs/ dan CLAUDE.md ke folder ini

  ${C.bold('rancang tasks')} [--status todo] [-v]
  ${C.bold('rancang show')}  <T-xx>           tampilkan detail satu task
  ${C.bold('rancang next')}                   cetak prompt untuk task pertama yang siap
  ${C.bold('rancang prompt')} <T-xx>          cetak prompt untuk satu task tertentu
  ${C.bold('rancang start')} <T-xx>           tandai sedang dikerjakan
  ${C.bold('rancang done')}  <T-xx>           tandai selesai
  ${C.bold('rancang fail')}  <T-xx> --note "alasannya"

Perubahan status langsung terlihat di papan Kanban dan roadmap yang sedang terbuka.

Variabel lingkungan: RANCANG_URL, RANCANG_TOKEN (menang atas ~/.rancang/config.json)
`;

/* --------------------------------------------------------------- utama */

const { flags, rest } = parseArgs(process.argv.slice(2));
const [command, ...args] = rest;

try {
  switch (command) {
    case 'login':
      await cmdLogin(flags);
      break;
    case 'logout':
      cmdLogout();
      break;
    case 'whoami':
      cmdWhoami();
      break;
    case 'plans':
      await cmdPlans();
      break;
    case 'pull':
      await cmdPull(args, flags);
      break;
    case 'tasks':
      await cmdTasks(flags);
      break;
    case 'show':
      await cmdShow(args, flags);
      break;
    case 'next':
      await cmdNext(args, flags);
      break;
    case 'prompt':
      await cmdPrompt(args, flags);
      break;
    case 'start':
      await cmdStatus(args, flags, 'doing');
      break;
    case 'done':
      await cmdStatus(args, flags, 'done');
      break;
    case 'fail':
      await cmdStatus(args, flags, 'failed');
      break;
    case 'reset':
      await cmdStatus(args, flags, 'todo');
      break;
    default:
      console.log(HELP);
      if (command) process.exitCode = 1;
  }
} catch (err) {
  die(err.message);
}
