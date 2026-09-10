// Ringkasan kode yang sudah ada, kalau plan ini menyasar repo yang berjalan.
//
// Pindaiannya dikirim CLI dari mesin kamu — server tidak punya akses ke
// filesystem-mu, dan tidak seharusnya punya. Panel ini hanya menampilkan apa yang
// sudah terkirim, beserta cara mengirimnya kalau belum.

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Boxes, Terminal, Unlink } from 'lucide-react';
import { del } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { Confirm, CopyButton } from './ui.jsx';

export default function RepoPanel({ planId, repo, onChanged }) {
  const qc = useQueryClient();
  const [lepas, setLepas] = useState(false);

  const perintah = `rancang scan ${planId}`;

  async function lepaskan() {
    try {
      await del(`/api/plans/${planId}/repo`);
      await Promise.all([qc.invalidateQueries({ queryKey: ['plan', planId] }), onChanged?.()]);
      toast.success('Plan dilepaskan dari repo. Tahap berikutnya kembali diperlakukan sebagai proyek baru.');
    } catch (err) {
      toast.error(err.message);
    }
  }

  if (!repo) {
    return (
      <section className="card mb-4 p-4">
        <div className="flex items-start gap-3">
          <Boxes size={16} className="mt-0.5 shrink-0 text-faint" />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium">Plan ini belum tahu kode yang sudah ada</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Kalau kamu merencanakan perubahan untuk repo yang sudah berjalan, kirim ringkasannya dulu.
              Tanpa itu, setiap tahap menganggap proyeknya dimulai dari nol — dan hasilnya mengusulkan
              membangun ulang yang sudah ada.
            </p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <code className="rounded bg-raised px-2 py-1 font-mono text-xs">{perintah}</code>
              <CopyButton text={perintah} label="Salin perintah" />
            </div>

            <p className="mt-2 flex items-start gap-1.5 text-[0.68rem] leading-relaxed text-faint">
              <Terminal size={12} className="mt-0.5 shrink-0" />
              Jalankan di dalam folder repo. Yang dikirim hanya bentuknya — daftar berkas, dependency,
              perintah, dan README. Isi kodenya tidak ikut.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="card mb-4 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <Boxes size={16} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <h3 className="flex flex-wrap items-baseline gap-2 text-sm font-medium">
            <span className="font-mono">{repo.root || 'repo'}</span>
            {repo.branch && <span className="chip !px-1.5 !py-0">{repo.branch}</span>}
            <span className="text-[0.68rem] font-normal text-faint">
              {repo.files} berkas · dipindai {relativeTime(repo.scannedAt)}
            </span>
          </h3>

          {Boolean(repo.detected?.length) && (
            <p className="mt-1.5 text-xs leading-relaxed">
              <span className="text-muted">Terdeteksi: </span>
              {repo.detected.join(', ')}
            </p>
          )}

          {Boolean(repo.languages?.length) && (
            <p className="mt-1 text-[0.68rem] text-faint">
              {repo.languages.map((l) => `${l.ext} (${l.n})`).join(' · ')}
            </p>
          )}

          {Boolean(repo.scripts?.length) && (
            <p className="mt-1 text-[0.68rem] text-faint">
              Perintah: <span className="font-mono">{repo.scripts.join(', ')}</span>
            </p>
          )}

          <p className="mt-2.5 text-[0.68rem] leading-relaxed text-faint">
            Ringkasan ini dikirim ke <strong className="text-muted">setiap tahap</strong> sebagai keadaan yang
            sudah ada. Jalankan <code className="rounded bg-raised px-1">{perintah}</code> lagi setelah repo
            berubah banyak — tahap yang sudah terkunci tidak ikut berubah.
          </p>
        </div>

        <div className="flex shrink-0 gap-1.5">
          <CopyButton text={perintah} label="Salin perintah" />
          <button type="button" className="btn btn-quiet" onClick={() => setLepas(true)}>
            <Unlink size={14} />
            Lepaskan
          </button>
        </div>
      </div>

      <Confirm
        open={lepas}
        onClose={() => setLepas(false)}
        title="Lepaskan plan dari repo?"
        body="Tahap yang dijalankan setelah ini kembali diperlakukan sebagai proyek baru. Dokumen yang sudah ditulis tidak berubah, dan pindaiannya bisa dikirim ulang kapan saja."
        confirmLabel="Lepaskan"
        onConfirm={lepaskan}
      />

    </section>
  );
}
