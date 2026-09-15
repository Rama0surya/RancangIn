// Lapisan data domain di atas db.js: workspace, plan, fitur, sub-fitur, task,
// dan konteks. Semua pemeriksaan hak akses berada di sini supaya route tetap tipis
// dan tidak ada jalur yang lupa memeriksa keanggotaan workspace.

import { all, get, run, tx, newId, nowIso, slugify, uniqueSlug } from './db.js';
import { forbidden, notFound, badRequest } from './lib/http.js';
import { ensureStages, stageStates } from './pipeline/stages.js';
import { listDocs, progressFromTasks, writeDoc, readDoc } from './pipeline/documents.js';
import { buildBreakdown, buildTaskIndex } from './pipeline/breakdown.js';
import { buildRoadmapDoc } from './pipeline/roadmap.js';
import { buildStatus, parseFindings, openDecisions } from './pipeline/status.js';
import { STAGES } from './pipeline/prompts.js';
import { repoSummary } from './pipeline/repo.js';

/* ------------------------------------------------------------ workspace */

export const workspacesOf = (userId) =>
  all(
    `SELECT w.*, m.role AS member_role,
            (SELECT COUNT(*) FROM plans p WHERE p.workspace_id = w.id) AS plan_count
     FROM workspaces w
     JOIN workspace_members m ON m.workspace_id = w.id
     WHERE m.user_id = ?
     ORDER BY w.created_at`,
    userId
  );

export function createWorkspace(userId, name) {
  const label = String(name || '').trim();
  if (!label) throw badRequest('Nama workspace masih kosong');
  return tx(() => {
    const id = newId();
    run(
      'INSERT INTO workspaces (id, owner_id, name, slug, created_at) VALUES (?, ?, ?, ?, ?)',
      id,
      userId,
      label,
      uniqueSlug('workspaces', 'slug', slugify(label, 'workspace')),
      nowIso()
    );
    run(
      'INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
      id,
      userId,
      'owner',
      nowIso()
    );
    return get('SELECT * FROM workspaces WHERE id = ?', id);
  });
}

/** Workspace pertama milik pengguna. Selalu ada karena dibuat saat pendaftaran. */
export function defaultWorkspace(userId) {
  const list = workspacesOf(userId);
  return list[0] || createWorkspace(userId, 'Workspace saya');
}

export function assertWorkspace(user, workspaceId) {
  const ws = get('SELECT * FROM workspaces WHERE id = ?', workspaceId);
  if (!ws) throw notFound('Workspace tidak ditemukan');
  const member = get(
    'SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    workspaceId,
    user.id
  );
  if (!member && user.role !== 'admin') throw forbidden('Kamu bukan anggota workspace ini');
  return ws;
}

/**
 * Ganti prinsip workspace.
 *
 * Hanya pemilik dan admin yang boleh: prinsip ini mengikat SELURUH plan di
 * workspace, termasuk milik anggota lain, jadi ia bukan preferensi pribadi.
 */
export function setPrinciples(user, workspaceId, principles) {
  const ws = assertWorkspace(user, workspaceId);
  const member = get(
    'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    workspaceId,
    user.id
  );
  if (user.role !== 'admin' && member?.role !== 'owner') {
    throw forbidden('Hanya pemilik workspace yang bisa mengubah prinsip');
  }

  // Dibatasi supaya tidak diam-diam memakan jendela konteks tiap tahap. 8.000
  // karakter kira-kira dua ribu token — sudah sangat lapang untuk sekumpulan
  // aturan, dan masih jauh dari mengganggu dokumen yang sedang ditulis.
  const teks = String(principles ?? '').trim().slice(0, 8000);
  run('UPDATE workspaces SET principles = ? WHERE id = ?', teks, ws.id);
  return teks;
}

export const workspaceMembers = (workspaceId) =>
  all(
    `SELECT u.id, u.email, u.name, m.role, m.created_at
     FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ? ORDER BY m.created_at`,
    workspaceId
  );

export function addWorkspaceMember(workspaceId, userId, role = 'member') {
  run(
    'INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    workspaceId,
    userId,
    role,
    nowIso()
  );
}

/* ----------------------------------------------------------------- plan */

export function createPlan({ user, workspaceId, name, idea, interviewMode, stackNote }) {
  const text = String(idea || '').trim();
  if (!text) throw badRequest('Tulis dulu idenya, satu paragraf cukup');

  const ws = workspaceId ? assertWorkspace(user, workspaceId) : defaultWorkspace(user.id);
  const label = String(name || '').trim() || text.split(/[.\n]/)[0].slice(0, 60).trim() || 'Proyek baru';

  // Gaya interogasi ditentukan sekali di awal dan tidak berubah setelahnya:
  // form = pertanyaan berpandu, esai = pengguna menulis bebas.
  const mode = interviewMode === 'esai' ? 'esai' : 'form';

  return tx(() => {
    const id = newId();
    run(
      `INSERT INTO plans (id, workspace_id, created_by, name, idea, status,
         interview_mode, stack_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      id,
      ws.id,
      user.id,
      label,
      text,
      mode,
      String(stackNote || '').trim(),
      nowIso(),
      nowIso()
    );
    ensureStages(id);
    return get('SELECT * FROM plans WHERE id = ?', id);
  });
}

/** Ambil plan sambil memastikan pengguna berhak membukanya. */
export function planFor(user, planId) {
  const plan = get('SELECT * FROM plans WHERE id = ?', planId);
  if (!plan) throw notFound('Plan tidak ditemukan');
  if (user.role !== 'admin') {
    const member = get(
      'SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
      plan.workspace_id,
      user.id
    );
    if (!member) throw forbidden('Plan ini bukan milik workspace kamu');
  }
  ensureStages(plan.id);
  return plan;
}

export const planBySlug = (slug) => get('SELECT * FROM plans WHERE share_slug = ?', slug);

export const plansIn = (workspaceId) =>
  all(
    `SELECT p.*,
       (SELECT COUNT(*) FROM plan_stages s WHERE s.plan_id = p.id AND s.status = 'locked') AS locked_count,
       (SELECT COUNT(*) FROM tasks t WHERE t.plan_id = p.id) AS task_count,
       (SELECT COUNT(*) FROM tasks t WHERE t.plan_id = p.id AND t.status = 'done') AS task_done
     FROM plans p WHERE p.workspace_id = ? ORDER BY p.updated_at DESC`,
    workspaceId
  );

export const touchPlan = (planId) => run('UPDATE plans SET updated_at = ? WHERE id = ?', nowIso(), planId);

export function deletePlan(planId) {
  run('DELETE FROM plans WHERE id = ?', planId);
}

export function setShare(planId, on) {
  if (!on) {
    run('UPDATE plans SET share_slug = NULL, updated_at = ? WHERE id = ?', nowIso(), planId);
    return null;
  }
  const existing = get('SELECT share_slug FROM plans WHERE id = ?', planId)?.share_slug;
  if (existing) return existing;
  const slug = uniqueSlug('plans', 'share_slug', newId(10));
  run('UPDATE plans SET share_slug = ?, updated_at = ? WHERE id = ?', slug, nowIso(), planId);
  return slug;
}

/**
 * Baca kolom JSON dengan aman.
 *
 * Isi kolom-kolom ini memang selalu ditulis aplikasi sendiri lewat
 * JSON.stringify, jadi seharusnya tidak pernah rusak. Tapi "seharusnya" bukan
 * jaminan: migrasi manual, pemulihan cadangan yang terpotong, atau galat disk
 * cukup untuk membuat satu baris tidak terurai — dan tanpa penjaga ini, satu
 * baris rusak membuat SELURUH papan Kanban membalas 500, bukan cuma kartu itu.
 */
function parseJson(raw, fallback) {
  try {
    const v = JSON.parse(raw ?? '');
    if (Array.isArray(fallback)) return Array.isArray(v) ? v : fallback;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function publicPlan(plan) {
  return {
    id: plan.id,
    workspaceId: plan.workspace_id,
    name: plan.name,
    idea: plan.idea,
    status: plan.status,
    interviewMode: plan.interview_mode || 'form',
    stackNote: plan.stack_note || '',
    modelOverrides: parseJson(plan.model_overrides, {}),
    // null berarti plan greenfield. Ringkasan saja, bukan seluruh pindaian:
    // daftar berkas utuh tidak ada gunanya di payload halaman plan.
    repo: repoSummary(parseJson(plan.repo_json, null)),
    shareSlug: plan.share_slug || null,
    createdAt: plan.created_at,
    updatedAt: plan.updated_at,
    stages: stageStates(plan.id),
    docs: listDocs(plan.id),
    counts: taskCounts(plan.id)
  };
}

export function taskCounts(planId) {
  const row = get(
    `SELECT
       (SELECT COUNT(*) FROM features WHERE plan_id = ?) AS features,
       (SELECT COUNT(*) FROM tasks WHERE plan_id = ?) AS total,
       (SELECT COUNT(*) FROM tasks WHERE plan_id = ? AND status = 'done') AS done,
       (SELECT COUNT(*) FROM tasks WHERE plan_id = ? AND status = 'doing') AS doing,
       (SELECT COUNT(*) FROM tasks WHERE plan_id = ? AND status = 'failed') AS failed`,
    planId,
    planId,
    planId,
    planId,
    planId
  );
  return row;
}

/* ---------------------------------------------------------------- fitur */

export const featuresOf = (planId) =>
  all('SELECT * FROM features WHERE plan_id = ? ORDER BY position, created_at', planId);

export const featureById = (planId, id) =>
  get('SELECT * FROM features WHERE id = ? AND plan_id = ?', id, planId);

export function insertFeature(planId, { title, summary = '', priority = 'MUST', position }) {
  const id = newId();
  const pos = position ?? (get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM features WHERE plan_id = ?', planId).p);
  run(
    `INSERT INTO features (id, plan_id, title, summary, priority, status, position, created_at)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`,
    id,
    planId,
    String(title).slice(0, 200),
    String(summary || ''),
    priority,
    pos,
    nowIso()
  );
  return featureById(planId, id);
}

/** Kunci pembanding judul fitur: beda huruf besar dan tanda baca tidak dihitung. */
const kunciJudul = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Tulis ulang seluruh fitur dari PRD, tanpa membuang pekerjaan yang menempel padanya.
 *
 * tasks.feature_id memakai ON DELETE CASCADE, jadi `DELETE FROM features` yang polos
 * ikut MENGHAPUS seluruh task — termasuk yang statusnya sudah done. Itu bukan dugaan:
 * sebuah task berstatus done terbukti lenyap tanpa sepatah peringatan pun ketika satu
 * fitur dihapus. Jadi kaitannya dilepas dulu, lalu disambung kembali lewat judul fitur
 * yang sama. Task yang fiturnya memang sudah tidak ada di PRD tetap hidup sebagai
 * pekerjaan lintas fitur, dan bisa dipetakan ulang lewat Roadmap.
 *
 * Sub-fitur ikut diselamatkan dengan cara yang sama, berikut kaitan task-nya — kalau
 * tidak, satu kali "urai ulang fitur" menghapus seluruh hasil pemecahan.
 */
export function replaceFeatures(planId, items) {
  return tx(() => {
    const kunciFitur = new Map(featuresOf(planId).map((f) => [f.id, kunciJudul(f.title)]));

    const tautanTask = new Map();
    for (const t of all('SELECT id, feature_id FROM tasks WHERE plan_id = ? AND feature_id IS NOT NULL', planId)) {
      if (kunciFitur.has(t.feature_id)) tautanTask.set(t.id, kunciFitur.get(t.feature_id));
    }

    const subLama = new Map(); // kunci judul fitur -> daftar sub-fitur berikut kode task-nya
    for (const [featureId, kunci] of kunciFitur) {
      const daftar = subfeaturesOf(featureId).map((s) => ({
        title: s.title,
        summary: s.summary,
        tasks: all('SELECT code FROM tasks WHERE subfeature_id = ?', s.id).map((t) => t.code)
      }));
      if (daftar.length) subLama.set(kunci, daftar);
    }

    run('UPDATE tasks SET feature_id = NULL WHERE plan_id = ?', planId);
    run('DELETE FROM features WHERE plan_id = ?', planId);

    const baru = items.map((f, i) => insertFeature(planId, { ...f, position: i }));
    const idBaru = new Map(baru.map((f) => [kunciJudul(f.title), f.id]));

    for (const [taskId, kunci] of tautanTask) {
      const id = idBaru.get(kunci);
      if (id) run('UPDATE tasks SET feature_id = ? WHERE id = ?', id, taskId);
    }

    // Dijalankan setelah task tersambung kembali: replaceSubfeatures mencari task
    // lewat feature_id, jadi urutannya menentukan apakah kaitannya ikut pulih.
    for (const [kunci, daftar] of subLama) {
      const id = idBaru.get(kunci);
      if (id) replaceSubfeatures(id, daftar);
    }

    syncBreakdownDoc(planId);
    return featuresOf(planId);
  });
}

export function updateFeature(planId, id, patch) {
  const f = featureById(planId, id);
  if (!f) throw notFound('Fitur tidak ditemukan');
  if ('title' in patch && !String(patch.title ?? '').trim()) throw badRequest('Judul fitur masih kosong');
  run(
    `UPDATE features SET title = COALESCE(?, title), summary = COALESCE(?, summary),
      priority = COALESCE(?, priority), status = COALESCE(?, status),
      position = COALESCE(?, position),
      accepted_at = CASE WHEN ? = 'accepted' THEN ? ELSE accepted_at END
     WHERE id = ? AND plan_id = ?`,
    patch.title ?? null,
    patch.summary ?? null,
    patch.priority ?? null,
    patch.status ?? null,
    patch.position ?? null,
    patch.status ?? '',
    nowIso(),
    id,
    planId
  );
  // Judul, ringkasan, dan prioritas fitur semuanya muncul di docs/08-rincian.md.
  syncBreakdownDoc(planId);
  return featureById(planId, id);
}

/**
 * Hapus satu fitur tanpa ikut menghapus pekerjaannya.
 *
 * Lihat keterangan di replaceFeatures: cascade di kolom feature_id akan melenyapkan
 * seluruh task milik fitur ini, termasuk yang sudah selesai. Task-nya dilepaskan
 * dulu supaya ia turun jadi pekerjaan lintas fitur — terlihat, dan bisa dipetakan
 * ulang. Sub-fitur memang ikut hilang: ia cuma pengelompok, dan bisa dibuat lagi.
 */
export function deleteFeature(planId, id) {
  return tx(() => {
    run('UPDATE tasks SET feature_id = NULL WHERE feature_id = ? AND plan_id = ?', id, planId);
    run('DELETE FROM features WHERE id = ? AND plan_id = ?', id, planId);
    syncBreakdownDoc(planId);
  });
}

/* ------------------------------------------------------------ sub-fitur */

export const subfeaturesOf = (featureId) =>
  all('SELECT * FROM subfeatures WHERE feature_id = ? ORDER BY position, created_at', featureId);

export const subfeaturesForPlan = (planId) =>
  all(
    `SELECT s.* FROM subfeatures s JOIN features f ON f.id = s.feature_id
     WHERE f.plan_id = ? ORDER BY f.position, s.position`,
    planId
  );

export const subfeatureById = (id) => get('SELECT * FROM subfeatures WHERE id = ?', id);

function insertOne(featureId, s, position) {
  const id = newId();
  run(
    `INSERT INTO subfeatures (id, feature_id, title, summary, status, position, created_at)
     VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
    id,
    featureId,
    String(s.title).slice(0, 200),
    String(s.summary || ''),
    position,
    nowIso()
  );
  return id;
}

/**
 * Ganti seluruh sub-fitur sebuah fitur, sekaligus kaitkan task ke masing-masing.
 *
 * Kaitan task itu yang dulu tidak pernah ada: kolom subfeature_id sudah lama
 * tersedia, tapi nol dari 33 task pernah terisi. Akibatnya node sub-fitur di
 * roadmap jadi pulau terputus — tidak menyambung ke pekerjaan mana pun.
 *
 * `items[].tasks` berisi KODE task (T-08). Yang tidak dikenal diabaikan diam-diam:
 * daftarnya datang dari model, dan menolak seluruh hasil karena satu kode salah
 * ketik lebih merugikan daripada melewatkan satu kaitan.
 */
export function replaceSubfeatures(featureId, items) {
  return tx(() => {
    // ON DELETE SET NULL di kolom subfeature_id membuat kaitan lama ikut lepas.
    run('DELETE FROM subfeatures WHERE feature_id = ?', featureId);

    const f = get('SELECT plan_id FROM features WHERE id = ?', featureId);
    const kode = new Map(
      all('SELECT id, code FROM tasks WHERE feature_id = ?', featureId).map((t) => [t.code, t.id])
    );

    items.forEach((s, i) => {
      const id = insertOne(featureId, s, i);
      for (const c of Array.isArray(s.tasks) ? s.tasks : []) {
        const taskId = kode.get(String(c).trim().toUpperCase());
        if (taskId) run('UPDATE tasks SET subfeature_id = ? WHERE id = ?', id, taskId);
      }
    });

    if (f?.plan_id) syncBreakdownDoc(f.plan_id);
    return subfeaturesOf(featureId);
  });
}

export function createSubfeature(featureId, { title, summary = '' }) {
  if (!String(title || '').trim()) throw badRequest('Judul sub-fitur masih kosong');
  return tx(() => {
    const pos = get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM subfeatures WHERE feature_id = ?', featureId).p;
    const id = insertOne(featureId, { title, summary }, pos);
    const f = get('SELECT plan_id FROM features WHERE id = ?', featureId);
    if (f?.plan_id) syncBreakdownDoc(f.plan_id);
    return subfeatureById(id);
  });
}

export function updateSubfeature(id, patch) {
  const s = subfeatureById(id);
  if (!s) throw notFound('Sub-fitur tidak ditemukan');
  return tx(() => {
    run(
      `UPDATE subfeatures SET title = COALESCE(?, title), summary = COALESCE(?, summary),
         position = COALESCE(?, position), status = COALESCE(?, status) WHERE id = ?`,
      patch.title?.trim() ? String(patch.title).slice(0, 200) : null,
      patch.summary ?? null,
      patch.position ?? null,
      patch.status ?? null,
      id
    );
    const f = get('SELECT plan_id FROM features WHERE id = ?', s.feature_id);
    if (f?.plan_id) syncBreakdownDoc(f.plan_id);
    return subfeatureById(id);
  });
}

export function deleteSubfeature(id) {
  const s = subfeatureById(id);
  if (!s) return;
  const f = get('SELECT plan_id FROM features WHERE id = ?', s.feature_id);
  run('DELETE FROM subfeatures WHERE id = ?', id);
  if (f?.plan_id) syncBreakdownDoc(f.plan_id);
}

/**
 * Pindahkan sebuah task ke sub-fitur lain, atau lepaskan dari semuanya.
 * Sub-fitur tujuan wajib berada di fitur yang sama dengan task-nya — memindahkan
 * task ke sub-fitur milik fitur lain menghasilkan roadmap yang berbohong.
 */
export function assignTaskSubfeature(planId, taskId, subfeatureId) {
  const t = get('SELECT feature_id FROM tasks WHERE id = ? AND plan_id = ?', taskId, planId);
  if (!t) throw notFound('Task tidak ditemukan');

  if (subfeatureId) {
    const s = subfeatureById(subfeatureId);
    if (!s) throw notFound('Sub-fitur tidak ditemukan');
    if (s.feature_id !== t.feature_id) throw badRequest('Sub-fitur itu milik fitur yang berbeda');
  }

  run('UPDATE tasks SET subfeature_id = ?, updated_at = ? WHERE id = ?', subfeatureId || null, nowIso(), taskId);
  syncBreakdownDoc(planId);
  return taskById(planId, taskId);
}

/* ----------------------------------------------------------------- task */

const TASK_STATUS = new Set(['todo', 'doing', 'done', 'failed']);
export const isTaskStatus = (s) => TASK_STATUS.has(s);

const rowToTask = (t) => ({
  id: t.id,
  planId: t.plan_id,
  featureId: t.feature_id,
  subfeatureId: t.subfeature_id,
  code: t.code,
  title: t.title,
  description: t.description,
  files: parseJson(t.files_json, []),
  deps: parseJson(t.deps_json, []),
  read: parseJson(t.read_json, []),
  verify: t.verify || '',
  acceptance: parseJson(t.acceptance_json, []),
  status: t.status,
  note: t.note,
  position: t.position,
  createdAt: t.created_at,
  updatedAt: t.updated_at
});

export const tasksOf = (planId) =>
  all('SELECT * FROM tasks WHERE plan_id = ? ORDER BY position, code', planId).map(rowToTask);

export const tasksOfFeature = (featureId) =>
  all('SELECT * FROM tasks WHERE feature_id = ? ORDER BY position, code', featureId).map(rowToTask);

export const taskById = (planId, id) => {
  const row = get('SELECT * FROM tasks WHERE id = ? AND plan_id = ?', id, planId);
  return row ? rowToTask(row) : null;
};

export const taskByCode = (planId, code) => {
  const row = get('SELECT * FROM tasks WHERE plan_id = ? AND code = ?', planId, String(code).toUpperCase());
  return row ? rowToTask(row) : null;
};

export function nextTaskCode(planId) {
  const rows = all('SELECT code FROM tasks WHERE plan_id = ?', planId);
  let max = 0;
  for (const r of rows) {
    const m = /^T-(\d+)$/.exec(r.code);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `T-${String(max + 1).padStart(2, '0')}`;
}

export function insertTask(planId, t) {
  const id = newId();
  const code = t.code || nextTaskCode(planId);
  const pos =
    t.position ?? get('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM tasks WHERE plan_id = ?', planId).p;
  run(
    `INSERT INTO tasks (id, plan_id, feature_id, subfeature_id, code, title, description,
       files_json, deps_json, read_json, verify, acceptance_json, status, note, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    planId,
    t.featureId || null,
    t.subfeatureId || null,
    code,
    String(t.title).slice(0, 250),
    String(t.description || ''),
    JSON.stringify(t.files || []),
    JSON.stringify(t.deps || []),
    JSON.stringify(t.read || []),
    String(t.verify || ''),
    JSON.stringify(t.acceptance || []),
    isTaskStatus(t.status) ? t.status : 'todo',
    String(t.note || ''),
    pos,
    nowIso(),
    nowIso()
  );
  return taskById(planId, id);
}

/**
 * Berapa banyak kemajuan yang akan hilang kalau daftar task ditulis ulang.
 *
 * Terukur sebelum penjagaan ini ada: satu klik "Urai task dari dokumen" mengubah
 * {done: 12, doing: 1} jadi {todo: 50}, dan docs/progress.md — berkas yang benar-benar
 * mendarat di repo pengguna — kehilangan dua belas centangnya. Diam-diam, sambil
 * membalas "50 task" seolah tidak terjadi apa-apa.
 */
export function progressAtRisk(planId, items) {
  const keep = new Set(items.map((t) => t.code).filter(Boolean));
  return tasksOf(planId).filter((t) => t.status !== 'todo' && !keep.has(t.code));
}

/**
 * Tulis ulang daftar task dari dokumen.
 *
 * Status dan catatan dipertahankan berdasarkan `code` yang cocok: menyusun ulang
 * dokumen tidak boleh berarti mengulang pekerjaan yang sudah selesai. Task yang
 * kodenya hilang dari dokumen memang ikut hilang — pemanggil yang memutuskan apakah
 * itu boleh, lewat progressAtRisk() di atas.
 */
export function replaceTasks(planId, items) {
  return tx(() => {
    const sebelumnya = new Map(tasksOf(planId).map((t) => [t.code, t]));

    run('DELETE FROM tasks WHERE plan_id = ?', planId);
    items.forEach((t, i) => {
      const lama = t.code ? sebelumnya.get(t.code) : null;
      insertTask(planId, {
        ...t,
        position: i,
        status: lama?.status ?? t.status,
        note: lama?.note ?? t.note
      });
    });
    syncProgressDoc(planId);
    syncBreakdownDoc(planId);
    return tasksOf(planId);
  });
}

export function updateTask(planId, id, patch) {
  const existing = taskById(planId, id);
  if (!existing) throw notFound('Task tidak ditemukan');
  if (patch.status && !isTaskStatus(patch.status)) throw badRequest(`Status "${patch.status}" tidak dikenal`);
  // Judul kosong lolos lewat COALESCE dan menghasilkan task tanpa nama yang tidak
  // bisa dikenali lagi di papan mana pun. Ditolak, bukan diterima lalu disesali.
  if ('title' in patch && !String(patch.title ?? '').trim()) throw badRequest('Judul task masih kosong');

  run(
    `UPDATE tasks SET title = COALESCE(?, title), description = COALESCE(?, description),
       status = COALESCE(?, status), note = COALESCE(?, note), position = COALESCE(?, position),
       feature_id = COALESCE(?, feature_id),
       files_json = COALESCE(?, files_json), deps_json = COALESCE(?, deps_json),
       read_json = COALESCE(?, read_json),
       verify = COALESCE(?, verify),
       acceptance_json = COALESCE(?, acceptance_json), updated_at = ?
     WHERE id = ? AND plan_id = ?`,
    patch.title ?? null,
    patch.description ?? null,
    patch.status ?? null,
    patch.note ?? null,
    patch.position ?? null,
    patch.featureId ?? null,
    patch.files ? JSON.stringify(patch.files) : null,
    patch.deps ? JSON.stringify(patch.deps) : null,
    // `read` menentukan berapa mahal konteks satu sesi coding agent — berkas ini
    // sendiri mencatat penghematan 30 ribu token per sesi. Sebelumnya ia ditulis
    // sekali oleh insertTask lalu tidak pernah bisa diperbaiki lagi: kolomnya tidak
    // ada di perintah UPDATE ini, tidak ada di panel sunting, dan tidak ada di
    // bentuk saran model. Satu-satunya field penting yang tidak bisa dikoreksi.
    patch.read ? JSON.stringify(patch.read) : null,
    patch.verify ?? null,
    patch.acceptance ? JSON.stringify(patch.acceptance) : null,
    nowIso(),
    id,
    planId
  );

  if (patch.status && patch.status !== existing.status) {
    logTaskEvent(id, 'status', { from: existing.status, to: patch.status, note: patch.note || '', via: patch.via || 'web' });
    syncProgressDoc(planId);
  }
  // docs/08-rincian.md dan docs/tasks.json ikut ke dalam .zip, jadi keduanya harus
  // menyusul setiap perubahan yang terlihat di sana — bukan hanya waktu task
  // dibangkitkan ulang. Tanpa ini, mengganti judul satu task lewat papan membuat
  // berkas yang justru dibaca coding agent menyebut judul yang sudah tidak ada.
  if (
    patch.status ||
    patch.title ||
    patch.featureId ||
    patch.deps ||
    patch.files ||
    patch.acceptance ||
    patch.verify ||
    patch.read
  ) {
    syncBreakdownDoc(planId);
  }
  touchPlan(planId);
  return taskById(planId, id);
}

export function deleteTask(planId, id) {
  run('DELETE FROM tasks WHERE id = ? AND plan_id = ?', id, planId);
  syncProgressDoc(planId);
  syncBreakdownDoc(planId);
}

export function logTaskEvent(taskId, kind, payload) {
  run(
    'INSERT INTO task_events (id, task_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
    newId(),
    taskId,
    kind,
    JSON.stringify(payload || {}),
    nowIso()
  );
}

export const taskEvents = (taskId) =>
  all('SELECT kind, payload_json, created_at FROM task_events WHERE task_id = ? ORDER BY created_at DESC LIMIT 50', taskId).map(
    (e) => ({ kind: e.kind, payload: parseJson(e.payload_json, {}), createdAt: e.created_at })
  );

/**
 * docs/08-rincian.md dan docs/tasks.json selalu mencerminkan keadaan terbaru.
 *
 * Disusun KODE dari basis data, bukan ditulis model — pola yang sama dengan
 * lock.js. Itu yang membuat isinya tidak bisa melenceng dari yang kamu lihat di
 * Roadmap, dan yang membuat rincian sub-fitur akhirnya ikut ke dalam .zip.
 * Sebelum ini, sub-fitur nol kemunculan di dokumen mana pun.
 */
export function syncBreakdownDoc(planId) {
  const fitur = featuresOf(planId);
  if (!fitur.length) return;

  const sub = subfeaturesForPlan(planId);
  const task = tasksOf(planId);

  writeDoc(planId, 'docs/08-rincian.md', buildBreakdown({ features: fitur, subfeatures: sub, tasks: task }), {
    source: 'rincian'
  });
  writeDoc(planId, 'docs/tasks.json', buildTaskIndex({ features: fitur, subfeatures: sub, tasks: task }), {
    source: 'rincian'
  });
  // Roadmap ikut ditulis di sini, bukan di tempat terpisah: ia turunan dari ketiga
  // bahan yang sama, jadi menulisnya di satu tempat membuat gambar di layar dan
  // berkas di dalam .zip mustahil menyebut urutan yang berbeda.
  writeDoc(
    planId,
    'docs/09-roadmap.md',
    buildRoadmapDoc({ plan: { id: planId }, features: fitur, tasks: task }),
    { source: 'roadmap' }
  );
}

/**
 * Segarkan SELURUH dokumen turunan sekaligus: rincian, indeks task, roadmap, dan
 * vonis kesiapan.
 *
 * Dipanggil di tempat yang sama dengan syncStatusDoc dulu dipanggil sendirian —
 * saat plan dibuka dan tepat sebelum diekspor. Alasannya ditemukan saat verifikasi:
 * docs/09-roadmap.md hanya lahir ketika ada task yang berubah, jadi plan yang sudah
 * lama jadi tidak pernah punya berkas itu sampai seseorang kebetulan menyentuh satu
 * task. Keempatnya turunan murni dari basis data dan writeDoc menolak menulis isi
 * yang sama persis, jadi memanggil semuanya di sini murah dan tidak menambah versi.
 */
export function syncDerivedDocs(planId) {
  syncBreakdownDoc(planId);
  syncStatusDoc(planId);
}

/**
 * Tulis ulang docs/00-status.md dari keadaan plan sekarang.
 *
 * Dipanggil dari mana pun keadaan plan berubah — tahap dijalankan, dikunci, task
 * berubah — dan sekali lagi tepat sebelum ekspor. Laporan kesiapan yang usang
 * lebih berbahaya daripada tidak ada laporan sama sekali: ia meyakinkan pembacanya
 * pada keadaan yang sudah tidak berlaku.
 */
export function syncStatusDoc(planId) {
  const plan = get('SELECT id, name FROM plans WHERE id = ?', planId);
  if (!plan) return;

  const task = tasksOf(planId);
  const stages = STAGES.map((s) => {
    const row = get(
      'SELECT status, stale, truncated FROM plan_stages WHERE plan_id = ? AND stage_id = ?',
      planId,
      s.id
    );
    return {
      id: s.id,
      title: s.title,
      status: row?.status || 'todo',
      stale: Boolean(row?.stale),
      truncated: Boolean(row?.truncated)
    };
  });

  writeDoc(
    planId,
    'docs/00-status.md',
    buildStatus({
      plan,
      stages,
      findings: parseFindings(readDoc(planId, 'docs/04-audit.md')),
      keputusan: openDecisions(readDoc(planId, 'docs/02-prd.md') + '\n' + readDoc(planId, 'docs/01-stack.md')),
      counts: {
        features: featuresOf(planId).length,
        subfeatures: subfeaturesForPlan(planId).length,
        tasks: task.length,
        done: task.filter((t) => t.status === 'done').length
      },
      tasksBerverifikasi: task.filter((t) => String(t.verify || '').trim()).length
    }),
    { source: 'status' }
  );
}

/** progress.md selalu mencerminkan status task terbaru, termasuk yang diubah CLI. */
export function syncProgressDoc(planId) {
  const rows = all('SELECT code, title, status FROM tasks WHERE plan_id = ? ORDER BY position, code', planId);
  if (rows.length) writeDoc(planId, 'docs/progress.md', progressFromTasks(rows), { source: 'progress' });
}

/* -------------------------------------------------------------- konteks */

export const contextItems = (planId) =>
  all('SELECT * FROM context_items WHERE plan_id = ? ORDER BY created_at', planId).map((c) => ({
    id: c.id,
    kind: c.kind,
    title: c.title,
    body: c.body,
    enabled: Boolean(c.enabled),
    createdAt: c.created_at
  }));

export function addContextItem(planId, { kind = 'note', title = '', body = '' }) {
  if (!String(body).trim()) throw badRequest('Isi konteks masih kosong');
  const id = newId();
  run(
    'INSERT INTO context_items (id, plan_id, kind, title, body, enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
    id,
    planId,
    String(kind).slice(0, 30),
    String(title).slice(0, 160),
    String(body),
    nowIso()
  );
  return contextItems(planId).find((c) => c.id === id);
}

export function updateContextItem(planId, id, patch) {
  run(
    `UPDATE context_items SET title = COALESCE(?, title), body = COALESCE(?, body),
       enabled = COALESCE(?, enabled) WHERE id = ? AND plan_id = ?`,
    patch.title ?? null,
    patch.body ?? null,
    patch.enabled === undefined ? null : patch.enabled ? 1 : 0,
    id,
    planId
  );
  return contextItems(planId).find((c) => c.id === id) || null;
}

export const deleteContextItem = (planId, id) =>
  run('DELETE FROM context_items WHERE id = ? AND plan_id = ?', id, planId);
