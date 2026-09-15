// Data permintaan perubahan dan penanda basi.
//
// Dipisah dari store.js karena pipeline/stages.js perlu memakainya, sementara
// store.js sudah mengimpor stages.js — mengimpornya balik membuat lingkaran yang
// di ESM bisa menghasilkan binding kosong tergantung urutan pemuatan. Berkas ini
// hanya bergantung pada db.js, jadi aman diimpor dari mana pun.

import { all, get, run, tx, newId, nowIso } from '../db.js';

/** Baca kolom JSON dengan aman; kolom rusak tidak boleh menggagalkan halaman. */
function parseJson(raw, fallback) {
  try {
    const v = JSON.parse(raw ?? '');
    if (Array.isArray(fallback)) return Array.isArray(v) ? v : fallback;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

const touchPlan = (planId) => run('UPDATE plans SET updated_at = ? WHERE id = ?', nowIso(), planId);

const rowToChange = (r) => ({
  id: r.id,
  request: r.request,
  entry: parseJson(r.entry_json, []),
  affected: parseJson(r.affected_json, []),
  reason: r.reason,
  model: r.model,
  status: r.status,
  createdAt: r.created_at,
  appliedAt: r.applied_at
});

export const changesOf = (planId) =>
  all('SELECT * FROM plan_changes WHERE plan_id = ? ORDER BY created_at DESC', planId).map(rowToChange);

/** Perubahan yang sedang dikerjakan. Sengaja hanya boleh satu pada satu waktu. */
export const openChange = (planId) => {
  const r = get(
    "SELECT * FROM plan_changes WHERE plan_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1",
    planId
  );
  return r ? rowToChange(r) : null;
};

/**
 * Catat perubahan sekaligus tandai tahap terdampak sebagai basi.
 *
 * Satu transaksi: penanda basi tanpa catatan perubahannya akan jadi peringatan
 * tanpa penjelasan, dan catatan tanpa penanda akan jadi rencana yang tidak pernah
 * terlihat di layar tahap.
 */
export function createChange(planId, { request, entry, affected, reason, model }) {
  return tx(() => {
    const id = newId();
    run(
      `INSERT INTO plan_changes (id, plan_id, request, entry_json, affected_json, reason, model, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      id,
      planId,
      String(request).slice(0, 4000),
      JSON.stringify(entry || []),
      JSON.stringify(affected || []),
      String(reason || '').slice(0, 500),
      String(model || '').slice(0, 80),
      nowIso()
    );

    for (const stageId of affected || []) {
      run('UPDATE plan_stages SET stale = 1 WHERE plan_id = ? AND stage_id = ?', planId, stageId);
    }
    touchPlan(planId);
    return openChange(planId);
  });
}

/** Tandai sekumpulan tahap sebagai basi. */
export function markStale(planId, stageIds) {
  const daftar = [...new Set(stageIds || [])].filter(Boolean);
  if (!daftar.length) return [];
  tx(() => {
    for (const id of daftar) {
      run('UPDATE plan_stages SET stale = 1 WHERE plan_id = ? AND stage_id = ?', planId, id);
    }
    touchPlan(planId);
  });
  return daftar;
}

/** Tahap yang masih ditandai basi. */
export const staleStages = (planId) =>
  all('SELECT stage_id FROM plan_stages WHERE plan_id = ? AND stale = 1', planId).map((r) => r.stage_id);

export function clearStale(planId, stageIds) {
  for (const id of stageIds || []) {
    run('UPDATE plan_stages SET stale = 0 WHERE plan_id = ? AND stage_id = ?', planId, id);
  }
}

export function closeChange(planId, changeId, status = 'applied') {
  run(
    'UPDATE plan_changes SET status = ?, applied_at = ? WHERE id = ? AND plan_id = ?',
    status,
    nowIso(),
    changeId,
    planId
  );
  // Membatalkan berarti menerima dokumen apa adanya, jadi penandanya ikut hilang.
  if (status === 'cancelled') {
    run('UPDATE plan_stages SET stale = 0 WHERE plan_id = ?', planId);
  }
  touchPlan(planId);
}
