#!/usr/bin/env node
// Uji end-to-end terhadap server yang sedang berjalan: daftar, buat plan, jalankan
// seluruh tahap, urai fitur dan task, ubah status, ekspor, lalu berbagi.
//
//   BASE_URL=http://127.0.0.1:8711 node scripts/smoke.mjs
//
// Pakai tier termurah dengan menyetel MODEL_* ke model flash sebelum menyalakan
// server kalau ingin biayanya sekecil mungkin.

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8711').replace(/\/+$/, '');
const t0 = Date.now();

let cookie = '';
let failures = 0;
const stamp = () => `${String((Date.now() - t0) / 1000).padStart(6, ' ')}s`;

const ok = (m) => console.log(`  ${stamp()}  ok    ${m}`);
const bad = (m) => {
  failures++;
  console.log(`  ${stamp()}  GAGAL ${m}`);
};
const head = (m) => console.log(`\n${m}`);

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-rancang-client': 'smoke',
      ...(cookie ? { cookie } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const setCookie = res.headers.getSetCookie?.() || [];
  for (const c of setCookie) {
    const pair = c.split(';')[0];
    if (pair.startsWith('rancang_session=')) cookie = pair;
  }

  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = { raw };
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data?.error || raw.slice(0, 200)}`);
  return data;
}

/**
 * Jalankan satu tahap dan tunggu event `done`.
 *
 * Dua langkah, bukan satu: POST /run cuma menyalakan pekerjaannya dan membalas
 * seketika, lalu GET /run-stream mengintipnya. Pemisahan itulah yang membuat
 * generate selamat ketika penontonnya pergi — menutup aliran tidak lagi
 * membatalkan apa pun.
 */
async function runStage(planId, stage, { mode = 'run', message = '' } = {}) {
  const mulai = await fetch(`${BASE}/api/plans/${planId}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rancang-client': 'smoke', cookie },
    body: JSON.stringify({ stage, mode, message })
  });
  if (!mulai.ok) throw new Error(`run ${stage} -> HTTP ${mulai.status}`);

  const res = await fetch(`${BASE}/api/plans/${planId}/run-stream?stage=${encodeURIComponent(stage)}`, {
    headers: { 'x-rancang-client': 'smoke', cookie }
  });
  if (!res.ok) throw new Error(`run-stream ${stage} -> HTTP ${res.status}`);

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let chars = 0;
  let model = '';
  let done = null;
  let error = null;

  while (true) {
    const { value, done: fin } = await reader.read();
    if (fin) break;
    buf += dec.decode(value, { stream: true });

    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const ev = block.match(/^event:\s*(.+)$/m)?.[1];
      const dataLine = block.match(/^data:\s*(.+)$/m)?.[1];
      if (!ev || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (ev === 'delta') chars += data.t.length;
      else if (ev === 'model') model = data.model;
      else if (ev === 'restart') chars = 0;
      else if (ev === 'done') done = data;
      else if (ev === 'error') error = data.message;
      // Potret awal: kalau tahapnya sudah rampung sebelum aliran ini terbuka,
      // hasilnya sudah ada di sini dan tidak akan terbit lagi sebagai event.
      else if (ev === 'snapshot' && data) {
        if (data.model) model = data.model;
        if (data.text) chars = data.text.length;
        if (data.done) done = data.done;
        if (data.error) error = data.error;
      }
    }
  }

  if (error) throw new Error(`tahap ${stage}: ${error}`);
  if (!done) throw new Error(`tahap ${stage}: aliran berakhir tanpa event done`);
  return { ...done, chars, model };
}

/* ------------------------------------------------------------------ mulai */

console.log(`Smoke test terhadap ${BASE}`);

// Rincian /api/health hanya diberikan ke pemanggil yang sudah masuk, jadi
// pemeriksaan pertama di sini sengaja hanya menyentuh kesimpulannya. Rinciannya
// diperiksa setelah akun uji dibuat, di bagian bawah.
head('server hidup');
try {
  const res = await fetch(`${BASE}/api/health`);
  const h = await res.json();
  if (typeof h.ok === 'boolean') ok(`server menjawab (ok: ${h.ok}, HTTP ${res.status})`);
  else bad('jawaban /api/health tidak dikenali');
  if (h.llm || h.db) bad('/api/health membocorkan rincian ke pemanggil anonim');
} catch (err) {
  bad(`tidak bisa menghubungi server — ${err.message}`);
  process.exit(1);
}

head('akun');
const email = `smoke-${Date.now()}@contoh.test`;
try {
  const cfg = await api('GET', '/api/auth/config');
  const signup = await api('POST', '/api/auth/signup', {
    email,
    password: 'katasandi-panjang',
    name: 'Penguji',
    invite: process.env.SIGNUP_INVITE_CODE || undefined
  });
  ok(`daftar sebagai ${signup.user.email} (peran: ${signup.user.role}${cfg.firstRun ? ', pengguna pertama' : ''})`);

  const me = await api('GET', '/api/auth/me');
  if (me.user.email === email) ok('sesi cookie berlaku');
  else bad('sesi tidak terbaca');
} catch (err) {
  bad(err.message);
  process.exit(1);
}

head('kesehatan');
try {
  const h = await api('GET', '/api/health');
  if (h.db?.ok) ok('database siap');
  else bad(`database bermasalah: ${h.db?.error}`);
  if (h.llm?.keyPresent) ok(`gateway ${h.llm.gateway}`);
  else bad('LLM_API_KEY kosong');
} catch (err) {
  bad(`kesehatan tidak terbaca — ${err.message}`);
}

head('plan');
let planId;
try {
  const { plan } = await api('POST', '/api/plans', {
    name: 'Kasir Warung Kopi',
    idea: 'Aplikasi kasir untuk warung kopi kecil. Pemilik mencatat pesanan di buku tulis dan sering salah hitung stok. Butuh pencatatan pesanan, stok bahan, dan laporan penjualan harian. Dipakai satu kasir di satu gerai, offline tidak wajib.'
  });
  planId = plan.id;
  ok(`plan dibuat: ${plan.id}`);

  await api('POST', '/api/plan/context', {
    planId,
    kind: 'catatan',
    title: 'Batasan perangkat',
    body: 'Kasir memakai tablet Android lama, layar 8 inci, koneksi kadang putus.'
  });
  ok('satu item konteks ditambahkan');
} catch (err) {
  bad(err.message);
  process.exit(1);
}

head('seluruh tahap');
const STAGES = [
  'interrogate', 'brief', 'stack', 'features', 'flows',
  'schema', 'contract', 'design', 'audit', 'tasks', 'agentkit'
];

// Gerbang Audit boleh menahan, dan itu BUKAN kegagalan uji.
//
// Audit memang bertugas menolak plan yang bertentangan dengan dirinya sendiri, dan
// pada ide yang cukup terbuka ia sering menemukan sesuatu yang sah. Versi
// sebelumnya melaporkannya sebagai "GAGAL" lalu berhenti, sehingga satu gerbang
// yang bekerja benar terlihat seperti tiga kerusakan. Yang dicatat sekarang: gerbang
// menahan, berapa temuannya, dan tahap mana yang jadi tidak terjangkau.
let tertahanAudit = 0;

for (const stage of STAGES) {
  try {
    const r = await runStage(planId, stage);
    const kunci = await api('POST', `/api/plans/${planId}/lock`, { stage, locked: true });
    if (kunci?.error && /BLOCKER/.test(kunci.error)) throw new Error(kunci.error);
    ok(`${stage.padEnd(11)} ${String(r.chars).padStart(5)} karakter -> ${r.file || '(percakapan)'} [${r.model}]${r.truncated ? ' TERPOTONG' : ''}`);
  } catch (err) {
    if (stage === 'audit' && /BLOCKER/.test(err.message)) {
      const { blockers } = await api('GET', `/api/plans/${planId}/findings`);
      tertahanAudit = blockers || 1;
      ok(`audit       gerbang menahan seperti seharusnya: ${tertahanAudit} temuan BLOCKER, tahap sesudahnya dilewati`);
      break;
    }
    bad(`${stage} — ${err.message}`);
    break;
  }
}

head('dekomposisi');
let firstFeature = null;
try {
  const { features, source } = await api('POST', '/api/plan/features/generate', { planId });
  firstFeature = features[0];
  if (features.length) ok(`${features.length} fitur diurai dari ${source} (tanpa panggilan model): ${features.map((f) => f.title).slice(0, 3).join(', ')}…`);
  else bad('tidak ada fitur yang terurai');
} catch (err) {
  bad(`fitur — ${err.message}`);
}

// Tanpa tahap Task yang jalan, tidak ada daftar task untuk diurai. Melaporkannya
// sebagai kerusakan menutupi sebabnya yang sebenarnya, yaitu gerbang audit.
if (tertahanAudit) {
  ok(`task dilewati — tahap Task tidak terjangkau selama ${tertahanAudit} temuan BLOCKER belum dibereskan`);
} else try {
  const { tasks, source } = await api('POST', '/api/plan/tasks/generate', { planId });
  if (tasks.length) {
    const linked = tasks.filter((t) => t.featureId).length;
    ok(`${tasks.length} task diurai dari ${source}, ${linked} tertaut ke fitur`);
    const withAc = tasks.filter((t) => t.acceptance.length).length;
    if (withAc) ok(`${withAc}/${tasks.length} task punya acceptance criteria`);
    else bad('tidak ada task yang punya acceptance criteria');
  } else bad('tidak ada task yang terurai');
} catch (err) {
  bad(`task — ${err.message}`);
}

if (firstFeature) {
  try {
    const { subfeatures, model } = await api('POST', '/api/plan/subfeatures/generate', { featureId: firstFeature.id });
    ok(`${subfeatures.length} sub-fitur untuk "${firstFeature.title}" [${model}]`);
  } catch (err) {
    bad(`sub-fitur — ${err.message}`);
  }
}

head('papan kerja');
try {
  const { tasks } = await api('GET', `/api/plan/tasks/list?planId=${planId}`);
  if (!tasks.length && tertahanAudit) {
    ok('papan kerja dilewati — belum ada task karena gerbang audit menahan');
    throw { dilewati: true };
  }
  if (!tasks.length) throw new Error('daftar task kosong');

  const target = tasks[0];
  await api('POST', '/api/plan/tasks/status-by-code', { planId, code: target.code, status: 'doing' });
  const after = await api('POST', '/api/plan/tasks/status-by-code', { planId, code: target.code, status: 'done', note: 'lewat smoke test' });
  if (after.task.status === 'done') ok(`${target.code} todo -> doing -> done (jalur CLI)`);
  else bad(`status tidak berubah: ${after.task.status}`);

  const ev = await api('GET', `/api/plan/tasks/${target.id}/events`);
  if (ev.events.length >= 2) ok(`${ev.events.length} jejak perubahan status tercatat`);
  else bad('jejak status tidak lengkap');

  const doc = await api('GET', `/api/plans/${planId}/doc?path=${encodeURIComponent('docs/progress.md')}`);
  if (doc.content.includes(`- [x] ${target.code}`)) ok('progress.md ikut tercentang otomatis');
  else bad('progress.md tidak tersinkron');

  await api('POST', '/api/plan/tasks/reset', { planId });
  const reset = await api('GET', `/api/plan/tasks/list?planId=${planId}`);
  if (reset.tasks.every((t) => t.status === 'todo')) ok('reset mengembalikan semua task ke todo');
  else bad('reset tidak bersih');
} catch (err) {
  if (!err?.dilewati) bad(`papan kerja — ${err.message}`);
}

head('chat revisi PRD');
try {
  const res = await fetch(`${BASE}/api/plan/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rancang-client': 'smoke', cookie },
    body: JSON.stringify({ planId, message: 'Bagian mana dari PRD yang paling berisiko salah tafsir oleh coding agent? Jawab singkat, jangan ubah apa pun.' })
  });
  const body = await res.text();
  const doneLine = body.split('\n').find((l) => l.startsWith('data:') && l.includes('"content"'));
  if (res.ok && doneLine) ok('chat menjawab dan menutup aliran dengan benar');
  else bad(`chat tidak menghasilkan jawaban (HTTP ${res.status})`);
} catch (err) {
  bad(`chat — ${err.message}`);
}

head('ekspor dan berbagi');
try {
  const res = await fetch(`${BASE}/api/plans/${planId}/export`, { headers: { cookie } });
  const buf = Buffer.from(await res.arrayBuffer());
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (res.ok && isZip && buf.length > 500) ok(`ekspor .zip valid, ${(buf.length / 1024).toFixed(1)} KB`);
  else bad(`ekspor tidak valid (${buf.length} byte)`);

  // Sebuah .zip yang "valid" pernah berarti sangat sedikit: plan yang tertahan
  // gerbang audit tetap menghasilkan arsip 41,9 KB yang tampak lengkap, padahal
  // isinya nol task dan empat pertentangan yang belum diputuskan. Yang diperiksa
  // di sini bukan lagi bentuk arsipnya, melainkan apakah ia jujur soal itu.
  const isiZip = buf.toString('latin1');
  if (isiZip.includes('docs/00-status.md')) ok('laporan kesiapan ikut di dalam .zip');
  else bad('docs/00-status.md tidak ikut diekspor');

  const status = await api('GET', `/api/plans/${planId}/doc?path=${encodeURIComponent('docs/00-status.md')}`);
  const vonis = /## (SIAP|BELUM SIAP) DIKERJAKAN/.exec(status.content || '')?.[1];
  if (!vonis) bad('laporan kesiapan tidak memuat vonis');
  else if (tertahanAudit && vonis === 'SIAP') bad('plan tertahan audit tapi dilaporkan SIAP');
  else ok(`vonis kesiapan "${vonis}" sejalan dengan keadaan plan`);

  const { shareSlug } = await api('POST', `/api/plans/${planId}/share`, { enabled: true });
  const shared = await fetch(`${BASE}/api/share/${shareSlug}`).then((r) => r.json());
  if (shared.plan?.name && Object.keys(shared.docs).length) {
    ok(`berbagi publik aktif: /p/${shareSlug} (${Object.keys(shared.docs).length} dokumen, tanpa login)`);
  } else bad('tautan berbagi tidak mengembalikan isi');
} catch (err) {
  bad(`ekspor/berbagi — ${err.message}`);
}

head('pemakaian');
try {
  const { totals, byModel } = await api('GET', `/api/usage?planId=${planId}`);
  console.log(`         ${totals.calls} panggilan · ${totals.prompt_tokens} prompt tok · ${totals.completion_tokens} jawaban tok · ${Number(totals.credits).toFixed(5)} kredit`);
  for (const m of byModel) {
    console.log(`         ${m.model.padEnd(32)} ${String(m.calls).padStart(2)}x  ${Number(m.credits).toFixed(5)} kredit`);
  }
  ok('pemakaian tercatat per plan');
} catch (err) {
  bad(`pemakaian — ${err.message}`);
}

console.log(
  failures
    ? `\n\x1b[31m${failures} pemeriksaan gagal\x1b[0m (${((Date.now() - t0) / 1000).toFixed(0)} detik)\n`
    : `\n\x1b[32mSemua pemeriksaan lolos\x1b[0m (${((Date.now() - t0) / 1000).toFixed(0)} detik)\n`
);
process.exit(failures ? 1 : 0);
