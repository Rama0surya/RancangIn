import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Paperclip, Plus, Trash2 } from 'lucide-react';
import { get, post, patch, del } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { Field, EmptyState, Modal, Spinner, ErrorNote, cx } from './ui.jsx';
import RepoPanel from './RepoPanel.jsx';

const KINDS = [
  { id: 'catatan', label: 'Catatan' },
  { id: 'batasan', label: 'Batasan' },
  { id: 'referensi', label: 'Referensi' },
  { id: 'contoh', label: 'Contoh data' }
];

export default function ContextPane({ planId, repo = null, onChanged }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ kind: 'catatan', title: '', body: '' });
  const [error, setError] = useState('');

  const query = useQuery({
    queryKey: ['context', planId],
    queryFn: () => get(`/api/plan/context?planId=${planId}`)
  });

  const items = query.data?.items || [];
  const invalidate = () => qc.invalidateQueries({ queryKey: ['context', planId] });

  async function add(e) {
    e.preventDefault();
    setError('');
    try {
      await post('/api/plan/context', { planId, ...form });
      setForm({ kind: 'catatan', title: '', body: '' });
      setOpen(false);
      invalidate();
      toast.success('Konteks ditambahkan');
    } catch (err) {
      setError(err.message);
    }
  }

  async function toggle(item) {
    await patch(`/api/plan/context/${item.id}`, { planId, enabled: !item.enabled });
    invalidate();
  }

  async function remove(item) {
    await del(`/api/plan/context/${item.id}?planId=${planId}`);
    invalidate();
    toast.success('Konteks dihapus');
  }

  if (query.isLoading) return <Spinner />;

  return (
    <div className="mx-auto max-w-3xl">
      {/* Kode yang sudah ada berdiri di atas bahan konteks biasa: ia bukan bahan
          bacaan tambahan melainkan keadaan yang membentuk seluruh rencana. */}
      <RepoPanel planId={planId} repo={repo} onChanged={onChanged} />

      <div className="mb-4 flex items-start justify-between gap-4">
        <p className="max-w-xl text-sm leading-relaxed text-muted">
          Bahan di sini ikut dibaca model setiap kali menyusun atau merevisi dokumen, dan saat chat PRD.
          Matikan sebuah bahan kalau sudah tidak berlaku — isinya tetap tersimpan.
        </p>
        <button type="button" className="btn btn-primary shrink-0" onClick={() => setOpen(true)}>
          <Plus size={14} />
          Tambah
        </button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={Paperclip}
          title="Belum ada konteks tambahan"
          body="Contoh yang berguna: batasan perangkat, aturan bisnis yang tidak muncul di interogasi, nama kolom yang wajib dipakai, atau contoh data asli."
        />
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id} className={cx('card p-3.5', !item.enabled && 'opacity-55')}>
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={item.enabled}
                  onChange={() => toggle(item)}
                  className="mt-1 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  aria-label={item.enabled ? 'Matikan konteks ini' : 'Aktifkan konteks ini'}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="chip !py-0 !text-[0.62rem]">{item.kind}</span>
                    <span className="text-sm font-medium">{item.title || 'Tanpa judul'}</span>
                    <span className="text-[0.65rem] text-faint">{relativeTime(item.createdAt)}</span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-muted">{item.body}</p>
                </div>
                <button
                  type="button"
                  className="btn btn-quiet btn-icon"
                  onClick={() => remove(item)}
                  aria-label="Hapus konteks"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Tambah konteks" width={560}>
        <form onSubmit={add} className="space-y-4">
          <Field label="Jenis" htmlFor="kind">
            <select
              id="kind"
              className="field"
              value={form.kind}
              onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}
            >
              {KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Judul" htmlFor="title">
            <input
              id="title"
              className="field"
              placeholder="Batasan perangkat"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            />
          </Field>

          <Field label="Isi" hint="Tulis apa adanya. Model membaca ini persis seperti yang kamu tulis." htmlFor="body">
            <textarea
              id="body"
              className="field min-h-32"
              required
              value={form.body}
              onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
            />
          </Field>

          <ErrorNote>{error}</ErrorNote>

          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Simpan
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
