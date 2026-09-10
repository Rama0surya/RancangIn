// Rute interogasi mode form.
//
// Penyusunan pertanyaan tetap lewat POST /api/plans/:id/run yang sudah ada — supaya
// gerbang kunci, pencatatan pemakaian, dan pencadangan model dipakai ulang. Berkas ini
// hanya menangani pembacaan dan autosave jawaban.

import { json, readJson, badRequest, notFound } from '../lib/http.js';
import { requireUser } from '../auth.js';
import { planFor } from '../store.js';
import { questionsOf, saveAnswer, interviewProgress, suggestAnswer } from '../pipeline/interview.js';
import { chatHistory } from '../pipeline/stages.js';
import { buildCtx } from '../pipeline/documents.js';

export function register(router) {
  router.get('/api/plan/interview', (req, res, { url }) => {
    const user = requireUser(req);
    const planId = url.searchParams.get('planId');
    if (!planId) throw badRequest('planId wajib diisi');
    const plan = planFor(user, planId);

    json(res, 200, {
      mode: plan.interview_mode || 'form',
      questions: questionsOf(plan.id),
      progress: interviewProgress(plan.id),
      // Asumsi model dan pernyataan "cukup" disimpan sebagai pesan, bukan pertanyaan.
      notes: chatHistory(plan.id, 'interrogate').filter((m) => m.role === 'assistant')
    });
  });

  /**
   * Autosave satu jawaban. Dipanggil seketika saat chip diklik atau "Lewati" ditekan,
   * dan setelah jeda ketik untuk kolom teks. Hanya field yang dikirim yang berubah,
   * jadi klik chip tidak menghapus isian "Lainnya" dan sebaliknya.
   */
  router.patch('/api/plan/interview/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const plan = planFor(user, body.planId);

    const patch = {};
    if (Array.isArray(body.choices)) patch.choices = body.choices;
    if (body.text !== undefined) patch.text = String(body.text);
    if (body.skipped !== undefined) patch.skipped = Boolean(body.skipped);

    if (!Object.keys(patch).length) throw badRequest('Tidak ada perubahan yang dikirim');

    const question = saveAnswer(plan.id, params.id, patch);
    if (!question) throw notFound('Pertanyaan tidak ditemukan');

    json(res, 200, { question, progress: interviewProgress(plan.id) });
  });

  /**
   * Susulkan saran untuk pertanyaan yang belum punya.
   *
   * Hanya terpakai pada plan lama: sejak saran ikut lahir bersama pertanyaannya,
   * baris baru selalu sudah terisi dan endpoint ini tidak pernah dipanggil.
   */
  router.post('/api/plan/interview/:id/suggest', async (req, res, { params }) => {
    const user = requireUser(req);
    const body = await readJson(req);
    const plan = planFor(user, body.planId);

    const question = await suggestAnswer({ plan, id: params.id, ctx: buildCtx(plan), userId: user.id });
    if (!question) throw notFound('Pertanyaan tidak ditemukan');

    json(res, 200, { question });
  });
}
