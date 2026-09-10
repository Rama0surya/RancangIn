// Eksekusi tahap yang lepas dari umur koneksi HTTP.
//
// Kenapa ini ada: sebelumnya seluruh pekerjaan hidup di dalam satu socket. Rute
// /run menyerahkan sse.signal ke runStage, dan openSse membatalkan sinyal itu
// begitu koneksi tutup. Di sisi klien, PlanDetail hanya merender StagesView saat
// tab "Tahap" aktif, sedangkan StagesView membatalkan fetch-nya saat unmount.
// Rangkaiannya: pindah tab → unmount → abort → panggilan model dibatalkan di
// tengah jalan. Teks yang sudah terkumpul hilang seluruhnya karena dokumen baru
// ditulis di akhir, dan kreditnya tetap terbakar tanpa tercatat.
//
// Sekarang pekerjaan dimulai lalu berdiri sendiri. SSE turun pangkat jadi sekadar
// jendela untuk mengintipnya: menutup jendela tidak menghentikan apa pun. Polanya
// meniru rute generate di routes/board.js, yang memang sudah tidak meneruskan
// signal dan karena itu selamat dari client disconnect.

import { runStage } from './stages.js';
import { conflict } from '../lib/http.js';
import { publicMessage } from '../llm/messages.js';
import { publish } from '../lib/bus.js';
import { run, nowIso } from '../db.js';

// Selesai bukan berarti langsung dibuang: tab yang kembali beberapa saat kemudian
// masih perlu melihat hasilnya. Lima menit cukup untuk itu, dan cukup pendek untuk
// tidak menahan memori di container yang dibatasi 1 GB.
const RETENTION_MS = 300000;

// Aplikasi ini satu proses dengan mem_limit 1g. Tanpa plafon, satu pengguna yang
// menekan "Jalankan" di banyak plan sekaligus bisa membuka belasan aliran model
// serentak dan menghabiskan memori sebelum satu pun selesai.
const MAX_ACTIVE = 4;

/** @type {Map<string, object>} kunci: `${planId}:${stageId}` */
const jobs = new Map();

const keyOf = (planId, stageId) => `${planId}:${stageId}`;

const isActive = (job) => job?.status === 'running';

export const getJob = (planId, stageId) => jobs.get(keyOf(planId, stageId)) || null;

export function activeCount() {
  let n = 0;
  for (const job of jobs.values()) if (isActive(job)) n++;
  return n;
}

/** Job yang sedang berjalan untuk sebuah plan — dipakai halaman yang baru dimuat. */
export function runningJobFor(planId) {
  for (const job of jobs.values()) {
    if (job.planId === planId && isActive(job)) return publicJob(job);
  }
  return null;
}

/** Bentuk job yang aman dikirim ke browser. Controller dan teks penuh tidak ikut. */
export function publicJob(job) {
  if (!job) return null;
  return {
    jobId: job.id,
    stage: job.stageId,
    mode: job.mode,
    status: job.status,
    model: job.model,
    startedAt: job.startedAt
  };
}

/**
 * Potret lengkap untuk klien yang baru menyambung.
 *
 * Sengaja berisi teks yang sudah terkumpul, BUKAN putar ulang tiap event delta.
 * Satu tahap panjang menghasilkan ribuan delta; menyimpannya semua demi bisa
 * diputar ulang hanya memindahkan pemborosan dari jaringan ke memori.
 */
export function snapshotOf(job) {
  if (!job) return null;
  return {
    jobId: job.id,
    stage: job.stageId,
    mode: job.mode,
    status: job.status,
    model: job.model,
    text: job.text,
    thinking: job.thinking,
    startedAt: job.startedAt,
    error: job.error,
    done: job.doneData
  };
}

function setRunRow(planId, stageId, status) {
  try {
    run(
      'UPDATE plan_stages SET run_status = ?, run_started_at = ? WHERE plan_id = ? AND stage_id = ?',
      status,
      status === 'running' ? nowIso() : null,
      planId,
      stageId
    );
  } catch {
    // Jejak ini hanya untuk memulihkan diri setelah restart. Kegagalan menulisnya
    // tidak boleh menjatuhkan pekerjaan yang sedang berjalan.
  }
}

function schedulePurge(job) {
  const timer = setTimeout(() => {
    const current = jobs.get(keyOf(job.planId, job.stageId));
    if (current === job) jobs.delete(keyOf(job.planId, job.stageId));
  }, RETENTION_MS);
  timer.unref?.();
}

/**
 * Mulai satu tahap. Mengembalikan job yang sudah berjalan.
 *
 * Kalau tahap yang sama sudah berjalan, job yang ada dikembalikan apa adanya —
 * bukan dijalankan dua kali. Dua tab yang menekan tombol bersamaan dulu bisa
 * membalapkan dua panggilan model ke bagian dokumen yang sama.
 */
export function startJob({ plan, stageId, mode = 'run', message = '', userId }) {
  const existing = getJob(plan.id, stageId);
  if (isActive(existing)) return existing;

  if (activeCount() >= MAX_ACTIVE) {
    // 409, bukan 500: ini keadaan yang sah dan bisa ditindaklanjuti pengguna,
    // bukan kerusakan server.
    throw conflict('Terlalu banyak tahap berjalan bersamaan. Tunggu salah satunya selesai.');
  }

  const controller = new AbortController();
  const job = {
    id: `${plan.id}-${stageId}-${Date.now().toString(36)}`,
    planId: plan.id,
    stageId,
    mode,
    status: 'running',
    model: '',
    text: '',
    thinking: '',
    error: '',
    doneData: null,
    startedAt: nowIso(),
    controller
  };

  jobs.set(keyOf(plan.id, stageId), job);
  setRunRow(plan.id, stageId, 'running');

  const emit = (event, data) => {
    // Potret diperbarui lebih dulu supaya klien yang menyambung tepat setelah
    // event ini terbit tidak pernah melihat keadaan yang lebih tua darinya.
    if (event === 'model') job.model = data?.model || job.model;
    else if (event === 'delta') job.text += data?.t || '';
    else if (event === 'reasoning') job.thinking += data?.t || '';
    else if (event === 'restart') {
      // Model cadangan mengambil alih: teks parsial dari model sebelumnya dibuang.
      job.text = '';
      job.thinking = '';
      job.model = data?.model || job.model;
    } else if (event === 'done') {
      job.doneData = data;
    }

    publish(plan.id, 'stage.event', { jobId: job.id, stage: stageId, event, data });
  };

  // Sengaja tidak di-await: pemanggil membalas seketika, pekerjaannya jalan sendiri.
  (async () => {
    try {
      await runStage({
        plan,
        stageId,
        mode,
        message,
        emit,
        // Sinyal milik job, BUKAN milik koneksi. Inilah satu baris yang membuat
        // pekerjaan selamat saat pengguna pindah tab.
        signal: controller.signal,
        userId
      });
      job.status = 'done';
    } catch (err) {
      const stopped = controller.signal.aborted;
      job.status = stopped ? 'stopped' : 'error';

      // Alasan aslinya menyebut saldo, kuota, dan nama penyedia — itu keterangan
      // untuk admin, bukan untuk orang yang cuma ingin menyusun rencana. Yang
      // utuh tetap tercatat di log; yang sampai ke layar sudah disaring.
      if (!stopped) console.error(`[jobs] ${plan.id}/${stageId} gagal —`, err);
      job.error = stopped ? 'Dihentikan.' : publicMessage(err);
      if (!stopped) emit('error', { message: job.error });
    } finally {
      job.finishedAt = nowIso();
      setRunRow(plan.id, stageId, job.status);
      publish(plan.id, 'stage.finished', publicJob(job));
      schedulePurge(job);
    }
  })();

  return job;
}

/** Batalkan tahap yang sedang berjalan. Satu-satunya cara menghentikannya. */
export function stopJob(planId, stageId) {
  const job = getJob(planId, stageId);
  if (!isActive(job)) return null;
  job.controller.abort();
  return publicJob(job);
}

/**
 * Dipanggil sekali saat boot.
 *
 * Job hidup di memori, jadi proses yang dimulai ulang di tengah generate
 * meninggalkan baris plan_stages bertanda 'running' yang tidak akan pernah
 * selesai — dan UI yang membacanya akan berputar selamanya. Tandai jujur.
 */
export function markInterruptedRuns() {
  try {
    const res = run("UPDATE plan_stages SET run_status = 'interrupted' WHERE run_status = 'running'");
    const n = res?.changes || 0;
    if (n) console.warn(`[jobs] ${n} tahap ditandai terputus karena proses dimulai ulang`);
  } catch {
    /* tabel belum ada saat pemeriksaan dini */
  }
}
