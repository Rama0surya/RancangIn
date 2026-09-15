// Tab Konteks dan chat revisi PRD.
//
// Chat di sini bukan sekadar tanya jawab: kalau pengguna meminta perubahan, model
// mengembalikan blok tambalan dan server menerapkannya ke bagian PRD yang sesuai.
// Blok itu disaring dari aliran supaya pengguna hanya membaca kalimat jawabannya.

import { json, readJson, badRequest } from '../lib/http.js';
import { openSse } from '../lib/sse.js';
import { requireUser } from '../auth.js';
import { all, run, newId, nowIso } from '../db.js';
import { planFor, contextItems, addContextItem, updateContextItem, deleteContextItem, touchPlan } from '../store.js';
import { readDoc, writeDoc, upsertSection, readSection, stripMarkers, contextBlock, tandaiBasiSetelahSunting } from '../pipeline/documents.js';
import { streamTier } from '../llm/router.js';
import { publicMessage } from '../llm/messages.js';
import { publish } from '../lib/bus.js';

const PATCHABLE = ['features', 'flows', 'schema', 'contract'];
const MARKER = ':::prd-patch';
const PATCH_RE = /:::prd-patch\s+section=([a-z]+)\s*\n([\s\S]*?)\n:::/g;

const SYSTEM = `Kamu asisten yang menemani pengguna membaca dan merapikan PRD yang sudah jadi.
Bahasa Indonesia. Pembaca akhir dokumen ini adalah AI coding agent, bukan investor.

Kamu punya dua cara menjawab:

1. PERTANYAAN atau SARAN — jawab biasa, ringkas, langsung ke inti. Tidak ada tambalan.

2. PERMINTAAN PERUBAHAN — tulis dulu satu sampai dua kalimat yang menjelaskan apa yang
   kamu ubah dan di bagian mana. Setelah itu lampirkan tambalan dengan bentuk persis:

:::prd-patch section=<nama-bagian>
<ISI PENUH bagian itu setelah diubah, dalam markdown>
:::

   Nama bagian yang boleh diubah hanya: features, flows, schema, contract.
   Isi tambalan harus bagian UTUH, bukan potongan atau diff. Bagian yang tidak
   berhubungan dengan permintaan harus keluar sama persis seperti sebelumnya,
   kata demi kata.
   Boleh melampirkan lebih dari satu tambalan kalau perubahannya memang menyentuh
   beberapa bagian.

Aturan keras:
- Jangan mengarang informasi yang belum pernah diputuskan pengguna. Tulis
  "BELUM DIPUTUSKAN" kalau memang belum ada.
- Jangan menambah fitur yang melanggar Non-goals di brief.
- Jangan melampirkan tambalan kalau pengguna hanya bertanya.`;

export function register(router) {
  /* -------------------------------------------------------------- konteks */

  router.get('/api/plan/context', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFor(user, url.searchParams.get('planId'));
    json(res, 200, { items: contextItems(plan.id) });
  });

  router.post('/api/plan/context', async (req, res) => {
    const user = requireUser(req);
    const { planId, kind, title, body } = await readJson(req);
    const plan = planFor(user, planId);
    const item = addContextItem(plan.id, { kind, title, body });
    json(res, 201, { item, items: contextItems(plan.id) });
  });

  router.patch('/api/plan/context/:id', async (req, res, { params }) => {
    const user = requireUser(req);
    const patch = await readJson(req);
    const plan = planFor(user, patch.planId);
    json(res, 200, { item: updateContextItem(plan.id, params.id, patch), items: contextItems(plan.id) });
  });

  router.del('/api/plan/context/:id', (req, res, { params, url }) => {
    const user = requireUser(req);
    const plan = planFor(user, url.searchParams.get('planId'));
    deleteContextItem(plan.id, params.id);
    json(res, 200, { ok: true, items: contextItems(plan.id) });
  });

  /* ----------------------------------------------------------------- chat */

  router.get('/api/plan/chat', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFor(user, url.searchParams.get('planId'));
    json(res, 200, {
      messages: all(
        "SELECT id, role, content, created_at FROM chat_messages WHERE plan_id = ? AND channel = 'prd' ORDER BY created_at",
        plan.id
      )
    });
  });

  router.del('/api/plan/chat', (req, res, { url }) => {
    const user = requireUser(req);
    const plan = planFor(user, url.searchParams.get('planId'));
    run("DELETE FROM chat_messages WHERE plan_id = ? AND channel = 'prd'", plan.id);
    json(res, 200, { ok: true });
  });

  router.post('/api/plan/chat', async (req, res) => {
    const user = requireUser(req);
    const { planId, message } = await readJson(req);
    const plan = planFor(user, planId);

    const text = String(message || '').trim();
    if (!text) throw badRequest('Pesan masih kosong');

    const prd = readDoc(plan.id, 'docs/02-prd.md');
    if (!prd.trim()) throw badRequest('PRD belum ada isinya. Jalankan tahap 4 sampai 7 dulu.');

    saveMessage(plan.id, 'user', text);

    const history = all(
      "SELECT role, content FROM chat_messages WHERE plan_id = ? AND channel = 'prd' ORDER BY created_at DESC LIMIT 12",
      plan.id
    ).reverse();

    const brief = readDoc(plan.id, 'docs/00-brief.md');
    const extra = contextBlock(plan.id);

    const preamble = `BRIEF:
"""
${brief.slice(0, 6000)}
"""

PRD SAAT INI:
"""
${stripMarkers(prd).slice(0, 24000)}
"""
${extra ? `\n${extra}\n` : ''}
Bagian PRD yang tersedia untuk ditambal: ${PATCHABLE.join(', ')}.`;

    const messages = [
      { role: 'user', content: preamble },
      { role: 'assistant', content: 'Siap. Aku sudah membaca brief, PRD, dan konteks yang dilampirkan.' },
      ...history.map(({ role, content }) => ({ role, content }))
    ];

    const sse = openSse(req, res);

    // Penyaring: tahan keluaran begitu penanda tambalan muncul.
    let full = '';
    let sent = 0;
    let cut = -1;

    const pump = (final = false) => {
      if (cut === -1) {
        const idx = full.indexOf(MARKER);
        if (idx !== -1) cut = idx;
      }
      const end = cut !== -1 ? cut : final ? full.length : Math.max(0, full.length - MARKER.length);
      if (end > sent) {
        sse.emit('delta', { t: full.slice(sent, end) });
        sent = end;
      }
    };

    try {
      sse.emit('start', { planId: plan.id });

      for await (const ev of streamTier({
        tier: 'fast',
        system: SYSTEM,
        messages,
        signal: sse.signal,
        purpose: 'chat:prd',
        planId: plan.id,
        userId: user.id
      })) {
        if (ev.type === 'model') sse.emit('model', { model: ev.model });
        else if (ev.type === 'fallback') sse.emit('fallback', { from: ev.from, to: ev.to, reason: ev.reason });
        else if (ev.type === 'delta') {
          full += ev.text;
          pump();
        } else if (ev.type === 'restart') {
          full = '';
          sent = 0;
          cut = -1;
          sse.emit('restart', { model: ev.model });
        }
      }
      pump(true);

      const { visible, applied } = applyPatches(plan.id, full);
      const reply = visible.trim() || 'Sudah aku terapkan ke PRD.';
      saveMessage(plan.id, 'assistant', reply);

      if (applied.length) {
        touchPlan(plan.id);
        publish(plan.id, 'prd.patched', { sections: applied });
      }

      sse.emit('done', { content: reply, applied });
    } catch (err) {
      if (!sse.closed) sse.emit('error', { message: publicMessage(err) || 'Chat gagal' });
    } finally {
      sse.close();
    }
  });
}

function saveMessage(planId, role, content) {
  run(
    'INSERT INTO chat_messages (id, plan_id, channel, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(),
    planId,
    'prd',
    role,
    content,
    nowIso()
  );
}

/** Terapkan setiap blok tambalan ke bagian PRD-nya; kembalikan teks tanpa blok itu. */
function applyPatches(planId, raw) {
  const applied = [];
  let doc = readDoc(planId, 'docs/02-prd.md');

  for (const [, section, body] of raw.matchAll(PATCH_RE)) {
    if (!PATCHABLE.includes(section)) continue;
    const content = body.trim();
    if (!content) continue;
    // Menolak tambalan yang jauh lebih pendek dari isi sekarang: itu tanda model
    // mengirim potongan, bukan bagian utuh seperti yang diminta.
    const current = readSection(doc, section);
    if (current && content.length < current.length * 0.4) continue;
    doc = upsertSection(doc, section, content);
    applied.push(section);
  }

  if (applied.length) {
    writeDoc(planId, 'docs/02-prd.md', doc, { source: 'chat' });
    // Tambalan chat mengubah PRD sama nyatanya dengan menjalankan ulang sebuah
    // tahap. Tanpa baris ini, Audit dan Task tetap terkunci dan tetap mengaku
    // sejalan dengan PRD yang sudah bukan PRD itu lagi.
    tandaiBasiSetelahSunting(planId, 'docs/02-prd.md', applied);
  }

  const visible = raw.replace(PATCH_RE, '').replace(/:::prd-patch[\s\S]*$/, '').trim();
  return { visible, applied };
}
