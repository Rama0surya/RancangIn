// Riwayat sebuah dokumen: daftar versi, perbandingan dengan isi sekarang, dan
// pemulihan.
//
// Yang ditonjolkan bukan waktunya melainkan PENYEBABNYA — "Tahap Fitur",
// "Chat PRD", "Suntingan manual". Pertanyaan yang sebenarnya dibawa orang ke
// layar ini adalah "kenapa dokumenku berubah", dan deretan cap waktu tidak
// menjawab itu.

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { History, RotateCcw } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { diffLines, ringkas } from '../lib/diff.js';
import { bytes, relativeTime } from '../lib/format.js';
import { Modal, Spinner, cx } from './ui.jsx';

const STAGE_LABEL = {
  interrogate: 'Interogasi',
  brief: 'Brief',
  stack: 'Stack',
  features: 'Fitur',
  flows: 'Alur & Halaman',
  schema: 'Skema Data',
  contract: 'Kontrak Teknis',
  audit: 'Audit',
  tasks: 'Task',
  agentkit: 'Aturan Agent'
};

export function labelSumber(source) {
  const s = String(source || '');
  if (s.startsWith('stage:')) {
    const id = s.slice(6);
    return `Tahap ${STAGE_LABEL[id] || id}`;
  }
  if (s === 'chat') return 'Chat PRD';
  if (s === 'manual') return 'Suntingan manual';
  if (s === 'progress') return 'Status task berubah';
  if (s === 'restore') return 'Dipulihkan dari versi lama';
  if (s === 'awal') return 'Sebelum riwayat dicatat';
  return s || 'Tidak tercatat';
}

export default function DocHistory({ planId, path, current, onRestored }) {
  const [open, setOpen] = useState(false);
  const [pilih, setPilih] = useState(null);
  const [memulihkan, setMemulihkan] = useState(false);

  const daftar = useQuery({
    queryKey: ['doc-versions', planId, path],
    queryFn: () => get(`/api/plans/${planId}/doc/versions?path=${encodeURIComponent(path)}`),
    enabled: open && Boolean(path)
  });

  const versi = useQuery({
    queryKey: ['doc-version', planId, pilih],
    queryFn: () => get(`/api/plans/${planId}/doc/versions/${pilih}`),
    enabled: Boolean(pilih)
  });

  const versions = daftar.data?.versions || [];
  const isiVersi = versi.data?.version?.content;

  // Selalu dibandingkan dengan isi SEKARANG, bukan dengan versi tetangganya.
  // Pertanyaan yang mau dijawab adalah "apa bedanya kalau aku kembali ke sini",
  // dan itu hanya terjawab oleh perbandingan terhadap keadaan sekarang.
  const beda = useMemo(() => {
    if (isiVersi === undefined) return null;
    const d = diffLines(isiVersi, current || '');
    return { ...d, baris: ringkas(d.rows) };
  }, [isiVersi, current]);

  async function pulihkan() {
    setMemulihkan(true);
    try {
      await post(`/api/plans/${planId}/doc/restore`, { versionId: pilih });
      toast.success('Dokumen dikembalikan ke versi itu');
      setOpen(false);
      setPilih(null);
      await onRestored?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setMemulihkan(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>
        <History size={14} />
        Riwayat
      </button>

      <Modal
        open={open}
        onClose={() => {
          setOpen(false);
          setPilih(null);
        }}
        title={`Riwayat ${path}`}
        width={920}
      >
        {daftar.isLoading ? (
          <Spinner />
        ) : !versions.length ? (
          <p className="py-8 text-center text-sm text-muted">
            Belum ada versi tercatat. Riwayat mulai terisi begitu dokumen ini ditulis lagi.
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[230px_minmax(0,1fr)]">
            <ul className="max-h-[58vh] space-y-1 overflow-y-auto pr-1">
              {versions.map((v, i) => (
                <li key={v.id}>
                  <button
                    type="button"
                    aria-pressed={pilih === v.id}
                    onClick={() => setPilih(v.id)}
                    className={cx(
                      'w-full rounded-lg border px-2.5 py-2 text-left transition-colors',
                      pilih === v.id ? 'border-accent bg-[var(--accent-soft)]' : 'border-line hover:bg-raised'
                    )}
                    style={{ minHeight: '2.25rem' }}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium">{labelSumber(v.source)}</span>
                      {i === 0 && <span className="chip shrink-0 !px-1.5 !py-0">kini</span>}
                    </span>
                    <span className="mt-0.5 block text-[0.66rem] text-faint">
                      {relativeTime(v.createdAt)} · {bytes(v.bytes)}
                    </span>
                    {v.model && (
                      <span className="mt-0.5 block truncate font-mono text-[0.62rem] text-faint">{v.model}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>

            <div className="min-w-0">
              {!pilih ? (
                <p className="py-10 text-center text-sm text-muted">
                  Pilih satu versi untuk melihat bedanya dengan isi sekarang.
                </p>
              ) : versi.isLoading || !beda ? (
                <Spinner />
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                    {beda.added === 0 && beda.removed === 0 ? (
                      <span className="text-muted">Sama persis dengan isi sekarang.</span>
                    ) : (
                      <span className="text-muted">
                        Kalau dipulihkan: <span className="text-ok">+{beda.removed}</span>{' '}
                        <span className="text-bad">−{beda.added}</span> baris
                      </span>
                    )}
                    {!beda.exact && (
                      <span className="text-warn">perbandingan kasar — dokumennya terlalu panjang</span>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary ml-auto"
                      disabled={memulihkan || (beda.added === 0 && beda.removed === 0)}
                      onClick={pulihkan}
                    >
                      <RotateCcw size={14} />
                      Pulihkan versi ini
                    </button>
                  </div>

                  <div className="max-h-[52vh] overflow-auto rounded-lg border border-line bg-surface">
                    <pre className="min-w-max font-mono text-[0.68rem] leading-[1.5]">
                      {beda.baris.map((r, i) =>
                        r.type === 'skip' ? (
                          <div key={i} className="bg-raised px-2 py-0.5 text-center text-faint">
                            ⋯ {r.count} baris sama
                          </div>
                        ) : (
                          <div
                            key={i}
                            className={cx(
                              'px-2',
                              // "del" = ada di versi lama, hilang di sekarang. Kalau
                              // dipulihkan ia KEMBALI, jadi ditandai hijau.
                              r.type === 'del' && 'bg-[color-mix(in_srgb,var(--ok)_16%,transparent)]',
                              r.type === 'add' && 'bg-[color-mix(in_srgb,var(--bad)_16%,transparent)]'
                            )}
                          >
                            <span className="mr-2 inline-block w-3 select-none text-faint">
                              {r.type === 'del' ? '+' : r.type === 'add' ? '−' : ' '}
                            </span>
                            {r.text || ' '}
                          </div>
                        )
                      )}
                    </pre>
                  </div>

                  <p className="mt-2 text-[0.66rem] leading-relaxed text-faint">
                    Hijau = baris yang akan kembali kalau versi ini dipulihkan. Merah = baris sekarang yang akan
                    hilang. Memulihkan tidak menghapus apa pun: isi sekarang sudah tersimpan sebagai versi
                    tersendiri, jadi bisa dikembalikan lagi.
                  </p>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
