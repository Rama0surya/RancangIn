// Mengajukan perubahan pada plan yang sudah jadi, dan mengikuti kemajuannya.
//
// Bedanya dengan membuka kunci: tahap terdampak DITANDAI basi, bukan diturunkan
// jadi draf. Dokumennya tetap terbaca, kuncinya tetap terpasang, kemajuannya
// tetap terlihat — dan kamu yang memutuskan tahap mana benar-benar perlu
// dijalankan ulang.

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { GitPullRequest, Loader2, X } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { Confirm, cx } from './ui.jsx';

export default function ChangePanel({ planId, stageMeta, onStages, bisaAjukan = true }) {
  const qc = useQueryClient();
  const [buka, setBuka] = useState(false);
  const [teks, setTeks] = useState('');
  const [kirim, setKirim] = useState(false);
  const [batal, setBatal] = useState(false);

  const query = useQuery({
    queryKey: ['changes', planId],
    queryFn: () => get(`/api/plans/${planId}/changes`)
  });

  const aktif = query.data?.open || null;
  const basi = query.data?.stale || [];
  const judul = Object.fromEntries((stageMeta || []).map((s) => [s.id, s.title]));

  const segar = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['changes', planId] }),
      qc.invalidateQueries({ queryKey: ['plan', planId] })
    ]);

  async function ajukan() {
    setKirim(true);
    try {
      const { change, summary, stages } = await post(`/api/plans/${planId}/changes`, { request: teks.trim() });
      onStages?.(stages);
      await segar();
      setTeks('');
      setBuka(false);
      toast.success(summary.text, { duration: 9000, description: change.reason || undefined });
    } catch (err) {
      toast.error(err.message, { duration: 8000 });
    } finally {
      setKirim(false);
    }
  }

  async function batalkan() {
    try {
      const { stages } = await post(`/api/plans/${planId}/changes/${aktif.id}/cancel`);
      onStages?.(stages);
      await segar();
      toast.info('Perubahan dibatalkan. Seluruh penanda basi dihapus.');
    } catch (err) {
      toast.error(err.message);
    }
  }

  /* ------------------------------------------------ perubahan berjalan */

  if (aktif) {
    const sisa = aktif.affected.filter((t) => basi.includes(t));
    const selesai = aktif.affected.length - sisa.length;

    return (
      <section className="card mb-5 p-4">
        <div className="flex flex-wrap items-start gap-3">
          <GitPullRequest size={16} className="mt-0.5 shrink-0 text-warn" />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium">Perubahan sedang dikerjakan</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted">{aktif.request}</p>
            {aktif.reason && (
              <p className="mt-1.5 text-[0.68rem] leading-relaxed text-faint">
                Dimulai dari <strong className="text-muted">{judul[aktif.entry[0]] || aktif.entry[0]}</strong> —{' '}
                {aktif.reason}
              </p>
            )}

            <div className="mt-3">
              <div className="mb-1.5 flex items-baseline justify-between text-[0.68rem]">
                <span className="text-muted">
                  {selesai} dari {aktif.affected.length} tahap sudah dijalankan ulang
                </span>
                <span className="font-mono tabular-nums text-faint">
                  {selesai}/{aktif.affected.length}
                </span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-raised">
                <div
                  className="h-full rounded-full bg-warn transition-all duration-300"
                  style={{ width: `${(selesai / Math.max(1, aktif.affected.length)) * 100}%` }}
                />
              </div>
            </div>

            <p className="mt-2.5 flex flex-wrap gap-1.5">
              {aktif.affected.map((t) => (
                <span
                  key={t}
                  className={cx('chip !px-1.5 !py-0', basi.includes(t) ? '!border-warn !text-warn' : '!text-faint')}
                >
                  {judul[t] || t}
                </span>
              ))}
            </p>

            <p className="mt-2.5 text-[0.68rem] leading-relaxed text-faint">
              Tahap bertanda kuning masih memakai dokumen lama. Kuncinya tidak dibuka — jalankan ulang lalu kunci
              lagi, dan kalau hasilnya ternyata sama persis, sisa rantainya ikut lepas sendiri.
            </p>
          </div>

          <button type="button" className="btn btn-quiet shrink-0" onClick={() => setBatal(true)}>
            <X size={14} />
            Batalkan
          </button>
        </div>

        <Confirm
          open={batal}
          onClose={() => setBatal(false)}
          title="Batalkan perubahan ini?"
          body="Seluruh penanda basi dihapus dan dokumen diterima apa adanya. Tahap yang sudah terlanjur dijalankan ulang tetap memakai hasil barunya."
          confirmLabel="Batalkan perubahan"
          onConfirm={batalkan}
        />
      </section>
    );
  }

  /* ---------------------------------------------------- belum ada yang jalan */

  // Mengajukan perubahan pada plan yang belum selesai tidak masuk akal: tahapnya
  // memang belum ada isinya untuk diubah. Tapi ini hanya menyembunyikan TOMBOLNYA
  // — blok perubahan berjalan di atas tetap tampil apa pun keadaannya.
  if (!bisaAjukan) return null;

  if (!buka) {
    return (
      <div className="mb-5">
        <button type="button" className="btn btn-ghost" onClick={() => setBuka(true)}>
          <GitPullRequest size={14} />
          Ajukan perubahan
        </button>
      </div>
    );
  }

  return (
    <section className="card mb-5 p-4">
      <h3 className="text-sm font-medium">Apa yang mau diubah?</h3>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        Tulis maksudnya, bukan tahapnya. Sistem yang menentukan dari mana perubahan itu harus dikerjakan, lalu
        menandai tahap mana saja yang ikut terpengaruh — tanpa membuka kunci satu pun.
      </p>

      <textarea
        className="field mt-3"
        rows={3}
        autoFocus
        placeholder="Contoh: tambahkan ekspor PDF selain .zip yang sudah ada. Atau: hapus fitur notifikasi email, ganti dengan notifikasi di dalam aplikasi."
        value={teks}
        onChange={(e) => setTeks(e.target.value)}
        disabled={kirim}
      />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={teks.trim().length < 10 || kirim} onClick={ajukan}>
          {kirim ? <Loader2 size={14} className="animate-spin" /> : <GitPullRequest size={14} />}
          {kirim ? 'Menganalisis dampak…' : 'Ajukan'}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={kirim}
          onClick={() => {
            setBuka(false);
            setTeks('');
          }}
        >
          Batal
        </button>
        <span className="text-xs text-faint">Satu panggilan model yang murah, hanya untuk menentukan titik masuknya.</span>
      </div>

      {Boolean(query.data?.changes?.length) && (
        <div className="mt-4 border-t border-line pt-3">
          <p className="eyebrow mb-1.5">Perubahan sebelumnya</p>
          <ul className="space-y-1">
            {query.data.changes.slice(0, 4).map((c) => (
              <li key={c.id} className="flex items-baseline gap-2 text-[0.68rem] text-faint">
                <span className={cx('chip !px-1.5 !py-0', c.status === 'applied' ? '!text-ok' : '!text-faint')}>
                  {c.status === 'applied' ? 'selesai' : 'dibatalkan'}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted">{c.request}</span>
                <span className="shrink-0">{relativeTime(c.appliedAt || c.createdAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
