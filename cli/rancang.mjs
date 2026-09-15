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

  const { task, counts, warning } = await call('POST', '/api/plan/tasks/status-by-code', {
    planId,
    code,
    status,
    note: flags.note || ''
  });

  const label = { doing: 'dikerjakan', done: 'selesai', failed: 'gagal', todo: 'dikembalikan ke belum' }[status];
  console.log(`  ${STATUS_MARK[status]} ${C.bold(task.code)} ${label} — ${task.title}`);
  // Peringatan, bukan penolakan: urutannya tetap milikmu, tapi kamu berhak tahu
  // kalau kamu baru saja melompatinya.
  if (warning) console.log(`  ${C.yellow('!')} ${warning}`);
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
// Kesiapan DIHITUNG SERVER dan dibaca apa adanya di sini.
//
// Dulu berkas ini menyalin ulang aturannya sendiri, sementara readyTasks() di
// server/pipeline/graph.js diekspor dan diuji tapi tidak pernah dipanggil siapa
// pun. Dua salinan aturan yang sama adalah dua salinan yang bisa berbeda — dan
// layar tidak punya satu pun dari keduanya. Sekarang satu jawaban dipakai CLI,
// papan Kanban, dan docs/09-roadmap.md.
async function cmdNext(_rest, flags) {
  const planId = repoPlan(flags);
  const { tasks, roadmap } = await call('GET', `/api/plan/tasks/list?planId=${planId}`);
  const siap = tasks.filter((t) => t.ready);

  if (!siap.length) {
    const sisa = tasks.filter((t) => t.status === 'todo');
    if (!sisa.length) return console.log(`\n  ${C.green('Semua task selesai.')}\n`);
    console.log(`\n  ${C.bold('Tidak ada task yang siap dikerjakan.')}`);
    console.log(`  ${sisa.length} task masih todo, tapi semuanya menunggu task lain:\n`);
    for (const t of sisa.slice(0, 5)) {
      console.log(`    ${t.code} menunggu ${(t.blockedBy || []).join(', ') || '(dependensi tidak dikenal)'}`);
    }
    console.log('');
    return;
  }

  // Di antara yang sama-sama siap, dahulukan yang paling banyak membuka jalan.
  // Itu pertanyaan yang benar saat kamu cuma sempat mengerjakan satu hal hari ini,
  // dan jawabannya sudah dihitung roadmap.js.
  const bobot = roadmap?.bobot || {};
  const pilih = [...siap].sort((a, b) => (bobot[b.code] || 0) - (bobot[a.code] || 0))[0];

  if (siap.length > 1) {
    const n = bobot[pilih.code] || 0;
    console.log(
      C.dim(
        `\n  ${siap.length} task siap; dipilih ${pilih.code}${n ? ` karena membuka ${n} task lain` : ''}.`
      )
    );
  }
  cetakPrompt(pilih, readJson(REPO_CFG)?.name);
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
  ${C.bold('rancang scan')} <planId>          kirim ringkasan repo ini supaya plan tahu kode yang ada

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

/* ---------------------------------------------------------------- scan */

// Folder yang tidak pernah berisi keputusan perancangan, hanya hasil dan cache.
// Melewatinya bukan sekadar penghematan: satu folder node_modules saja bisa
// berisi puluhan ribu berkas dan menenggelamkan seluruh susunan repo aslinya.
const LEWATI = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', 'coverage',
  '__pycache__', '.venv', 'venv', '.idea', '.vscode', '.pytest_cache',
  'bin', 'obj', 'Pods', '.gradle', '.mypy_cache'
]);

// Berkas biner dan turunan build tidak memberi tahu apa pun soal rancangan.
const EKSTENSI_LEWATI = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg', 'bmp', 'avif',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp4', 'mp3', 'wav', 'mov', 'webm', 'pdf',
  'zip', 'tar', 'gz', 'rar', '7z', 'jar', 'war',
  'exe', 'dll', 'so', 'dylib', 'wasm', 'class', 'pyc',
  'db', 'sqlite', 'sqlite3', 'lock', 'map'
]);

const MANIFEST_CLI = [
  'package.json', 'requirements.txt', 'pyproject.toml', 'go.mod', 'Cargo.toml',
  'composer.json', 'Gemfile', 'pom.xml', 'build.gradle', 'docker-compose.yml', 'Dockerfile'
];

const BATAS_BERKAS = 4000;

/** Jelajahi folder, kembalikan daftar berkas beserta ukurannya. */
async function jelajah(akar) {
  const keluar = [];
  const antre = [''];

  while (antre.length && keluar.length < BATAS_BERKAS) {
    const relatif = antre.shift();
    let isi;
    try {
      isi = await fsp.readdir(path.join(akar, relatif), { withFileTypes: true });
    } catch {
      continue; // folder tanpa izin baca dilewati, bukan menggagalkan pindaian
    }

    for (const d of isi) {
      if (d.name.startsWith('.') && d.name !== '.github') continue;
      if (LEWATI.has(d.name)) continue;

      const rel = relatif ? `${relatif}/${d.name}` : d.name;
      if (d.isDirectory()) {
        antre.push(rel);
        continue;
      }
      if (!d.isFile()) continue;

      const ext = (rel.split('.').pop() || '').toLowerCase();
      if (rel.includes('.') && EKSTENSI_LEWATI.has(ext)) continue;

      try {
        const st = await fsp.stat(path.join(akar, rel));
        keluar.push({ path: rel, bytes: st.size });
      } catch {
        /* berkas hilang di tengah jelajah */
      }
      if (keluar.length >= BATAS_BERKAS) break;
    }
  }

  return keluar.sort((a, b) => a.path.localeCompare(b.path));
}

async function bacaKalauAda(file, batas = 4000) {
  try {
    const isi = await fsp.readFile(file, 'utf8');
    return isi.length > batas ? isi.slice(0, batas) : isi;
  } catch {
    return null;
  }
}

/** Keterangan git dibaca dari berkas .git, bukan dengan menjalankan git. */
async function infoGit(akar) {
  const head = await bacaKalauAda(path.join(akar, '.git', 'HEAD'), 200);
  if (!head) return {};

  const cabang = /ref:\s*refs\/heads\/(.+)/.exec(head.trim())?.[1] || '';
  let commit = head.trim();
  if (cabang) {
    commit = (await bacaKalauAda(path.join(akar, '.git', 'refs', 'heads', cabang), 60))?.trim() || '';
  }

  const cfg = (await bacaKalauAda(path.join(akar, '.git', 'config'), 4000)) || '';
  const remote = /url\s*=\s*(.+)/.exec(cfg)?.[1]?.trim() || '';

  return { branch: cabang, commit: commit.slice(0, 40), remote };
}

/**
 * Kirim ringkasan repo ini ke sebuah plan.
 *
 * Yang dikirim BENTUK repo, bukan isi kodenya: daftar berkas, manifest, README,
 * dan keterangan git. Isi kode akan meledakkan prompt setiap tahap tanpa menambah
 * satu pun keputusan yang bisa diambil dari sana.
 */
async function cmdScan(rest, flags) {
  const planId = rest[0] || readJson(REPO_CFG)?.planId;
  if (!planId) {
    die('Sebutkan plan-nya: rancang scan <planId>   (lihat daftarnya: rancang plans)');
  }

  const akar = path.resolve(flags.dir || '.');
  console.log(`\n  Memindai ${akar}`);

  const files = await jelajah(akar);
  if (!files.length) die('Tidak ada berkas yang bisa dipindai di folder ini.');
  if (files.length >= BATAS_BERKAS) {
    console.log(C.yellow(`  Berhenti di ${BATAS_BERKAS} berkas — repo ini besar, ringkasannya tetap dibuat.`));
  }

  // Manifest dicari di akar DAN di subfolder. Membatasinya ke akar pernah membuat
  // seluruh dependency sebuah repo tidak terbaca: package.json akarnya kosong,
  // sementara framework-nya terdaftar di web/package.json.
  const manifests = {};
  const kandidat = new Set();
  for (const nama of MANIFEST_CLI) kandidat.add(nama);
  for (const f of files) {
    if (MANIFEST_CLI.includes(f.path.split('/').pop()) && f.path.split('/').length <= 4) {
      kandidat.add(f.path);
    }
  }
  for (const rel of [...kandidat].slice(0, 12)) {
    const isi = await bacaKalauAda(path.join(akar, rel));
    if (isi !== null) manifests[rel] = isi;
  }

  let readme = null;
  for (const nama of ['README.md', 'readme.md', 'README.MD', 'README']) {
    readme = await bacaKalauAda(path.join(akar, nama), 2500);
    if (readme !== null) break;
  }

  const scan = {
    root: path.basename(akar),
    files,
    manifests,
    readme: readme || '',
    git: await infoGit(akar)
  };

  const { repo } = await call('PUT', `/api/plans/${planId}/repo`, { scan });

  console.log(`  ${files.length} berkas, ${Object.keys(manifests).length} manifest${readme ? ', README terbaca' : ''}`);
  if (repo?.detected?.length) console.log(`  Terdeteksi: ${repo.detected.join(', ')}`);
  if (repo?.scripts?.length) console.log(`  Perintah  : ${repo.scripts.join(', ')}`);

  // Diikat ke folder ini juga, supaya perintah berikutnya tidak perlu id lagi.
  const lokal = readJson(REPO_CFG) || {};
  await fsp.writeFile(
    path.join(akar, REPO_CFG),
    JSON.stringify({ ...lokal, planId, url: config().url }, null, 2) + '\n',
    'utf8'
  );

  console.log(C.green('\n  Terkirim.') + ' Tahap yang dijalankan setelah ini tahu kode yang sudah ada.');
  console.log(C.dim('  Jalankan ulang setelah repo berubah banyak.\n'));
}

/* ---------------------------------------------------------------- utama */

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
    case 'scan':
      await cmdScan(args, flags);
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
