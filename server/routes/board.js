// Rute Fitur -> Sub-fitur -> Task. Bentuk path mengikuti aplikasi rujukan
// (/api/plan/features/..., /api/plan/tasks/...) supaya CLI dan frontend seragam.

import { json, readJson, badRequest, notFound, conflict } from '../lib/http.js';
import { openSse } from '../lib/sse.js';
import { get } from '../db.js';
import { requireUser } from '../auth.js';
import { publish, subscribe } from '../lib/bus.js';
import {
  planFor,
  featuresOf,
  featureById,
  insertFeature,
  replaceFeatures,
  updateFeature,
  deleteFeature,
  subfeaturesForPlan,
  replaceSubfeatures,
  tasksOf,
  tasksOfFeature,
  taskById,
  taskByCode,
  insertTask,
  replaceTasks,
  progressAtRisk,
  updateTask,
  deleteTask,
  taskEvents,
  taskCounts,
  isTaskStatus,
  syncProgressDoc,
  touchPlan
} from '../store.js';
import { readDoc } from '../pipeline/documents.js';
import { parseFeatures, parseTasks, matchTasksToFeatures, generateSubfeatures, generateTasksForFeature } from '../pipeline/decompose.js';
import { normalizeGraph } from '../pipeline/graph.js';
import { run, nowIso } from '../db.js';

/** Ambil plan dari id fitur, sekalian memeriksa hak akses. */
function viaFeature(user, featureId) {
  const row = get('SELECT plan_id FROM features WHERE id = ?', featureId);
  if (!row) throw notFound('Fitur tidak ditemukan');
  const plan = planFor(user, row.plan_id);
  return { plan, feature: featureById(plan.id, featureId) };
}

function viaTask(user, taskId) {
  const row = get('SELECT plan_id FROM tasks WHERE id = ?', taskId);
  if (!row) throw notFound('Task tidak ditemukan');
  const plan = planFor(user, row.plan_id);
  return { plan, task: taskById(plan.id, taskId) };
}

const planFromQuery = (user, url) => {
  const id = url.searchParams.get('planId');
  if (!id) throw badRequest('planId wajib diisi');
  return planFor(user, id);
};

export function register(router) {
  /* ---------------------------------------------------------------- fitur */

  router.get('/api/plan/features/list', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFromQuery(user, url);
    json(res, 200, { features: featuresOf(plan.id), subfeatures: subfeaturesForPlan(plan.id) });
  });

  /**
   * Fitur diurai dari bagian Fitur di PRD, bukan dibuat ulang oleh model.
   * Tahap 4 sudah menuliskannya dalam bentuk yang ketat, jadi ini gratis dan
   * hasilnya persis sama dengan yang dibaca pengguna di PRD.
   */
  router.post('/api/plan/features/generate', async (req, res) => {
    const user = requireUser(req);
    const { planId } = await readJson(req);
    const plan = planFor(user, planId);

    const parsed = parseFeatures(readDoc(plan.id, 'docs/02-prd.md'));
    if (!parsed.length) {
      throw badRequest('Bagian Fitur di PRD belum ada. Jalankan tahap 4 (Fitur) dulu.');
    }

    const features = replaceFeatures(plan.id, parsed);
    touchPlan(plan.id);
    publish(plan.id, 'features.replaced', { count: features.length });
    json(res, 200, { features, source: 'prd' });
  });

  router.post('/api/plan/features/create', async (req, res) => {
    const user = requireUser(req);
    const { planId, title, summary, priority } = await readJson(req);
    const plan = planFor(user, planId);
    if (!String(title || '').trim()) throw badRequest('Judul fitur masih kosong');

    const feature = insertFeature(plan.id, { title, summary, priority });
    publish(plan.id, 'features.changed', { id: feature.id });
    json(res, 201, { feature });
  });

  router.patch('/api/plan/features/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaFeature(user, params.id);
    const patch = await readJson(req);
    const feature = updateFeature(plan.id, params.id, patch);
    publish(plan.id, 'features.changed', { id: params.id });
    json(res, 200, { feature });
  });

  router.del('/api/plan/features/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaFeature(user, params.id);
    deleteFeature(plan.id, params.id);
    publish(plan.id, 'features.changed', { id: params.id, deleted: true });
    json(res, 200, { ok: true, features: featuresOf(plan.id) });
  });

  /* ------------------------------------------------------------ sub-fitur */

  router.get('/api/plan/subfeatures/list', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFromQuery(user, url);
    json(res, 200, { subfeatures: subfeaturesForPlan(plan.id) });
  });

  // Satu-satunya bagian dekomposisi yang memanggil model: sub-fitur tidak ada
  // di dokumen mana pun, jadi harus disusun. Memakai tier "fast".
  router.post('/api/plan/subfeatures/generate', async (req, res) => {
    const user = requireUser(req);
    const { featureId } = await readJson(req);
    const { plan, feature } = viaFeature(user, featureId);
    if (!feature) throw notFound('Fitur tidak ditemukan');

    const { items, model } = await generateSubfeatures({ plan, feature, userId: user.id });
    if (!items.length) throw badRequest('Model tidak menghasilkan sub-fitur yang bisa dipakai');

    const subfeatures = replaceSubfeatures(feature.id, items);
    publish(plan.id, 'subfeatures.changed', { featureId: feature.id });
    json(res, 200, { subfeatures, model });
  });

  /* ----------------------------------------------------------------- task */

  router.get('/api/plan/tasks/list', (req, res, { url }) => {
    const user = requireUser(req);
    const featureId = url.searchParams.get('featureId');

    if (featureId) {
      const { plan } = viaFeature(user, featureId);
      return json(res, 200, { tasks: tasksOfFeature(featureId), counts: taskCounts(plan.id) });
    }

    const plan = planFromQuery(user, url);
    json(res, 200, { tasks: tasksOf(plan.id), counts: taskCounts(plan.id) });
  });

  /**
   * Tanpa featureId: task diurai dari docs/03-tasks.md hasil tahap 9 — gratis,
   * dan penomoran T-xx-nya tetap sama dengan yang tertulis di dokumen.
   * Dengan featureId: model menyusun task tambahan khusus fitur itu.
   */
  router.post('/api/plan/tasks/generate', async (req, res) => {
    const user = requireUser(req);
    const { planId, featureId, force } = await readJson(req);

    if (featureId) {
      const { plan, feature } = viaFeature(user, featureId);
      const existing = tasksOf(plan.id);
      const { items, model } = await generateTasksForFeature({
        plan,
        feature,
        existingCodes: existing.map((t) => t.code),
        userId: user.id
      });
      if (!items.length) throw badRequest('Model tidak menghasilkan task yang bisa dipakai');

      const created = items.map((t) => insertTask(plan.id, { ...t, featureId: feature.id }));
      syncProgressDoc(plan.id);
      touchPlan(plan.id);
      publish(plan.id, 'tasks.changed', { featureId: feature.id, added: created.length });
      return json(res, 200, { tasks: created, model, source: 'model' });
    }

    const plan = planFor(user, planId);
    const parsed = parseTasks(readDoc(plan.id, 'docs/03-tasks.md'));
    if (!parsed.length) {
      throw badRequest('docs/03-tasks.md belum ada isinya. Jalankan tahap Task dulu.');
    }

    // Menulis ulang daftar task menghapus task yang kodenya tidak ada lagi di dokumen —
    // berikut statusnya. Kalau yang hilang termasuk pekerjaan yang sudah dikerjakan atau
    // selesai, berhenti dan katakan; jangan hapus diam-diam.
    const berisiko = progressAtRisk(plan.id, parsed);
    if (berisiko.length && !force) {
      throw conflict(
        `${berisiko.length} task yang sudah dikerjakan akan hilang karena kodenya tidak ada lagi di dokumen.`,
        { atRisk: berisiko.map((t) => ({ code: t.code, title: t.title, status: t.status })) }
      );
    }

    // Rapikan grafnya sebelum disimpan: rujukan menggantung dibuang, siklus diputus,
    // dan urutan ditulis ulang secara topologis. Tanpa ini, satu dependensi yang salah
    // arah membuat `rancang next` tidak pernah menemukan task yang siap dikerjakan.
    const { tasks: rapi, warnings } = normalizeGraph(parsed);

    const features = featuresOf(plan.id);
    const byTitle = new Map(features.map((f) => [f.title, f.id]));
    const matched = matchTasksToFeatures(rapi, features);

    const tasks = replaceTasks(
      plan.id,
      matched.map((t) => ({ ...t, featureId: t.featureTitle ? byTitle.get(t.featureTitle) : null }))
    );
    touchPlan(plan.id);
    publish(plan.id, 'tasks.replaced', { count: tasks.length });
    json(res, 200, { tasks, source: 'dokumen', warnings });
  });

  router.post('/api/plan/tasks/create', async (req, res) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const plan = planFor(user, body.planId);
    if (!String(body.title || '').trim()) throw badRequest('Judul task masih kosong');

    const task = insertTask(plan.id, body);
    syncProgressDoc(plan.id);
    touchPlan(plan.id);
    publish(plan.id, 'tasks.changed', { id: task.id });
    json(res, 201, { task });
  });

  router.patch('/api/plan/tasks/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaTask(user, params.id);
    const task = updateTask(plan.id, params.id, await readJson(req));
    publish(plan.id, 'tasks.changed', { id: task.id, status: task.status });
    json(res, 200, { task, counts: taskCounts(plan.id) });
  });

  router.del('/api/plan/tasks/:id', (req, res, { params }) => {
    const user = requireUser(req);
    const { plan } = viaTask(user, params.id);
    deleteTask(plan.id, params.id);
    publish(plan.id, 'tasks.changed', { id: params.id, deleted: true });
    json(res, 200, { ok: true, counts: taskCounts(plan.id) });
  });

  router.get('/api/plan/tasks/:id/events', (req, res, { params }) => {
    const user = requireUser(req);
    viaTask(user, params.id);
    json(res, 200, { events: taskEvents(params.id) });
  });

  // Dipakai papan Kanban saat memindahkan beberapa kartu sekaligus.
  router.post('/api/plan/tasks/bulk-status', async (req, res) => {
    const user = requireUser(req);
    const { planId, ids, status } = await readJson(req);
    const plan = planFor(user, planId);

    if (!isTaskStatus(status)) throw badRequest(`Status "${status}" tidak dikenal`);
    if (!Array.isArray(ids) || !ids.length) throw badRequest('Tidak ada task yang dipilih');

    for (const id of ids) if (taskById(plan.id, id)) updateTask(plan.id, id, { status });
    publish(plan.id, 'tasks.changed', { bulk: ids.length, status });
    json(res, 200, { tasks: tasksOf(plan.id), counts: taskCounts(plan.id) });
  });

  router.post('/api/plan/tasks/reset', async (req, res) => {
    const user = requireUser(req);
    const { planId } = await readJson(req);
    const plan = planFor(user, planId);

    run("UPDATE tasks SET status = 'todo', note = '', updated_at = ? WHERE plan_id = ?", nowIso(), plan.id);
    syncProgressDoc(plan.id);
    publish(plan.id, 'tasks.replaced', { reset: true });
    json(res, 200, { tasks: tasksOf(plan.id), counts: taskCounts(plan.id) });
  });

  /**
   * Aliran perubahan langsung. Papan Kanban yang terbuka ikut bergerak saat CLI
   * menandai task selesai di terminal.
   */
  router.get('/api/plan/tasks/stream', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFromQuery(user, url);

    const sse = openSse(req, res);
    sse.emit('hello', { planId: plan.id, counts: taskCounts(plan.id) });

    const off = subscribe(plan.id, ({ event, payload }) => {
      if (!sse.emit(event, payload)) off();
    });
    sse.signal.addEventListener('abort', off, { once: true });
  });

  /* ------------------------------------------------------------------ CLI */

  /**
   * Dipakai `rancang start T-01` dan `rancang done T-01`. CLI mengenal task lewat
   * kode yang tertulis di docs/03-tasks.md, bukan lewat id internal.
   */
  router.post('/api/plan/tasks/status-by-code', async (req, res) => {
    const user = requireUser(req);
    const { planId, code, status, note } = await readJson(req);
    const plan = planFor(user, planId);

    if (!isTaskStatus(status)) throw badRequest(`Status "${status}" tidak dikenal`);

    const task = taskByCode(plan.id, code);
    if (!task) throw notFound(`Task ${code} tidak ada di plan ini`);

    const updated = updateTask(plan.id, task.id, { status, note: note ?? '', via: 'cli' });
    publish(plan.id, 'tasks.changed', { id: updated.id, status: updated.status, via: 'cli' });
    json(res, 200, { task: updated, counts: taskCounts(plan.id) });
  });
}
