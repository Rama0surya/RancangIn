import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText, Pencil, RefreshCw, Save, X } from 'lucide-react';
import { get, put } from '../lib/api.js';
import { DOC_LABEL } from '../lib/doc.js';
import { bytes, relativeTime } from '../lib/format.js';
import Markdown from './Markdown.jsx';
import DocHistory from './DocHistory.jsx';
import { CopyButton, EmptyState, Spinner, cx } from './ui.jsx';

export default function DocsPane({ plan, initialPath }) {
  const qc = useQueryClient();
  const docs = plan.docs || [];

  const [path, setPath] = useState(initialPath || docs[0]?.path || '');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  // Dokumen bisa bertambah setelah sebuah tahap dijalankan; pilih yang pertama
  // begitu daftarnya terisi.
  useEffect(() => {
    if (!path && docs.length) setPath(docs[0].path);
  }, [docs, path]);

  const query = useQuery({
    queryKey: ['doc', plan.id, path],
    queryFn: () => get(`/api/plans/${plan.id}/doc?path=${encodeURIComponent(path)}`),
    enabled: Boolean(path)
  });

  const content = query.data?.content || '';

  async function save() {
    setSaving(true);
    try {
      await put(`/api/plans/${plan.id}/doc`, { path, content: draft });
      qc.invalidateQueries({ queryKey: ['doc', plan.id] });
      qc.invalidateQueries({ queryKey: ['plan', plan.id] });
      setEditing(false);
      toast.success('Tersimpan');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (!docs.length) {
    return (
      <EmptyState
        icon={FileText}
        title="Belum ada dokumen"
        body="Dokumen muncul begitu tahapnya dijalankan. Mulai dari tab Tahap."
      />
    );
  }

  const single = docs.length === 1;

  return (
    <div className={cx('grid gap-5', !single && 'lg:grid-cols-[210px_minmax(0,1fr)]')}>
      {!single && (
      <aside className="lg:sticky lg:top-20 lg:self-start">
        <ul className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {docs.map((d) => (
            <li key={d.path} className="shrink-0 lg:w-full">
              <button
                type="button"
                onClick={() => {
                  setPath(d.path);
                  setEditing(false);
                }}
                className={cx(
                  'w-full rounded-lg px-2.5 py-2 text-left transition-colors',
                  path === d.path ? 'bg-raised' : 'hover:bg-raised'
                )}
              >
                <span className="block text-sm font-medium leading-tight">{DOC_LABEL[d.path] || d.path}</span>
                <span className="mt-0.5 block font-mono text-[0.62rem] text-faint">{d.path}</span>
                <span className="mt-0.5 block text-[0.62rem] text-faint">
                  {bytes(d.size)} · {relativeTime(d.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      )}

      <section className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <code className="rounded bg-raised px-2 py-1 text-xs">{path}</code>
          <div className="ml-auto flex gap-1.5">
            {editing ? (
              <>
                <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
                  <Save size={14} />
                  Simpan
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>
                  <X size={14} />
                  Batal
                </button>
              </>
            ) : (
              <>
                <CopyButton text={content} />
                <DocHistory
                  planId={plan.id}
                  path={path}
                  current={content}
                  onRestored={async () => {
                    await Promise.all([
                      qc.invalidateQueries({ queryKey: ['doc', plan.id] }),
                      qc.invalidateQueries({ queryKey: ['doc-versions', plan.id] }),
                      qc.invalidateQueries({ queryKey: ['plan', plan.id] })
                    ]);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setDraft(content);
                    setEditing(true);
                  }}
                >
                  <Pencil size={14} />
                  Sunting
                </button>
              </>
            )}
          </div>
        </div>

        {/* Kegagalan memuat dokumen dulu tidak punya tampilan sama sekali: isinya
            jatuh ke string kosong dan kartunya terender polos, seolah dokumennya
            memang kosong. Sekali terpantau panel ini juga bisa menggantung di
            "Memuat…" tanpa jalan keluar. Keduanya butuh hal yang sama — keadaan
            yang mengatakan apa yang terjadi, dan satu tombol untuk mencoba lagi. */}
        {query.isError ? (
          <div className="card space-y-3 p-5">
            <p className="text-sm font-medium text-bad">Dokumen ini gagal dimuat.</p>
            <p className="text-xs leading-relaxed text-muted">{query.error?.message || 'Sambungan ke server terputus.'}</p>
            <button type="button" className="btn btn-ghost !text-xs" onClick={() => query.refetch()}>
              <RefreshCw size={13} />
              Coba lagi
            </button>
          </div>
        ) : query.isLoading ? (
          <div className="space-y-3">
            <Spinner />
            <div className="text-center">
              <button type="button" className="btn btn-quiet !text-xs" onClick={() => query.refetch()}>
                <RefreshCw size={13} />
                Terlalu lama? Muat ulang
              </button>
            </div>
          </div>
        ) : editing ? (
          <>
            <textarea
              className="field min-h-[60vh] font-mono !text-xs leading-relaxed"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
            />
            <p className="mt-2 text-xs text-faint">
              Penyunting sengaja mentah: dokumen ini dibaca mesin. Jangan hapus baris penanda{' '}
              <code className="rounded bg-raised px-1">{'<!-- rancang:… -->'}</code> di PRD — penanda itu yang
              membuat tiap tahap bisa dijalankan ulang tanpa menimpa bagian lain.
            </p>
          </>
        ) : (
          <div className="card p-5">
            <Markdown>{content}</Markdown>
          </div>
        )}
      </section>
    </div>
  );
}
