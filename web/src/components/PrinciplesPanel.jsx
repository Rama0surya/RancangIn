// Prinsip workspace: aturan yang mengikat SELURUH plan di dalamnya.
//
// Bedanya dengan tab Konteks — yang berlaku per plan dan bersifat bahan bacaan —
// prinsip di sini masuk sebagai BATASAN ke setiap tahap di setiap plan, dan tahap
// Audit ikut memeriksa kepatuhannya.
//
// Diciutkan secara bawaan. Ini setelan yang diisi sekali lalu jarang disentuh;
// membiarkannya terbuka membuat halaman plan terasa seperti halaman setelan.

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, Save, Scale } from 'lucide-react';
import { patch } from '../lib/api.js';
import { cx } from './ui.jsx';

const CONTOH = [
  'Contoh yang berguna — tulis yang memang berlaku di semua proyekmu:',
  '',
  '- Bahasa dan runtime yang boleh dipakai, dan yang dilarang.',
  '- Basis data yang dipakai, beserta alasannya.',
  '- Batas yang tidak boleh dilanggar: tanpa layanan berbayar, tanpa dependensi',
  '  yang butuh lisensi, harus jalan tanpa internet, dan sejenisnya.',
  '- Cara pengujian yang kamu terima sebagai bukti sebuah task selesai.'
].join('\n');

export default function PrinciplesPanel({ workspaceId, workspaceName, principles = '', bisaUbah = true }) {
  const qc = useQueryClient();
  const [buka, setBuka] = useState(false);
  const [draf, setDraf] = useState(principles);
  const [menyimpan, setMenyimpan] = useState(false);

  // Berganti workspace harus mengganti isinya juga, bukan menyisakan draf lama.
  useEffect(() => setDraf(principles), [principles, workspaceId]);

  const berubah = draf.trim() !== String(principles || '').trim();
  const jumlahBaris = draf.trim() ? draf.trim().split('\n').filter((b) => b.trim()).length : 0;

  async function simpan() {
    setMenyimpan(true);
    try {
      await patch(`/api/workspaces/${workspaceId}`, { principles: draf });
      await qc.invalidateQueries({ queryKey: ['workspaces'] });
      await qc.invalidateQueries({ queryKey: ['plans'] });
      toast.success(
        draf.trim()
          ? 'Prinsip tersimpan. Berlaku untuk tahap yang dijalankan setelah ini.'
          : 'Prinsip dikosongkan.'
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setMenyimpan(false);
    }
  }

  return (
    <section className="card mt-6 overflow-hidden">
      <button
        type="button"
        aria-expanded={buka}
        onClick={() => setBuka((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-raised"
      >
        <Scale size={15} className="shrink-0 text-faint" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Prinsip workspace</span>
          <span className="mt-0.5 block text-xs text-muted">
            {jumlahBaris
              ? `${jumlahBaris} aturan berlaku untuk semua plan di ${workspaceName || 'workspace ini'}`
              : 'Belum diisi — tiap plan baru mulai tanpa batasan bawaan'}
          </span>
        </span>
        <ChevronDown size={15} className={cx('shrink-0 text-faint transition-transform', buka && 'rotate-180')} />
      </button>

      {buka && (
        <div className="border-t border-line px-4 py-4">
          <p className="mb-3 text-xs leading-relaxed text-muted">
            Aturan di sini dikirim ke <strong className="text-ink">setiap tahap di setiap plan</strong> sebagai
            batasan yang mengikat, dan tahap Audit memeriksa kepatuhannya. Berbeda dari tab Konteks yang cuma
            bahan bacaan untuk satu plan.
          </p>

          <textarea
            className="field min-h-[11rem] font-mono !text-xs leading-relaxed"
            value={draf}
            onChange={(e) => setDraf(e.target.value)}
            disabled={!bisaUbah}
            spellCheck={false}
            placeholder={CONTOH}
          />

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {bisaUbah ? (
              <>
                <button type="button" className="btn btn-primary" onClick={simpan} disabled={!berubah || menyimpan}>
                  <Save size={14} />
                  Simpan prinsip
                </button>
                {berubah && (
                  <button type="button" className="btn btn-ghost" onClick={() => setDraf(principles)}>
                    Batal
                  </button>
                )}
              </>
            ) : (
              <span className="text-xs text-muted">
                Hanya pemilik workspace yang bisa mengubah ini.
              </span>
            )}
            <span className="ml-auto text-[0.68rem] text-faint">
              Berlaku untuk tahap yang dijalankan setelah disimpan, bukan yang sudah terkunci.
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
