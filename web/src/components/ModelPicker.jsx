// Pemilih model. Dipakai di dua tempat: setelan global (per tier) dan baris
// tahap (timpaan khusus satu plan).
//
// Dua keputusan yang membentuk komponen ini:
//
// 1. Model yang sedang mati TIDAK disembunyikan dan TETAP bisa dipilih. Penyedia
//    di gateway ini kehabisan token lalu terisi lagi; menghilangkan pilihannya
//    hanya membuat orang mengira modelnya lenyap. Yang ditampilkan justru
//    keadaannya, supaya pilihan diambil sadar.
//
// 2. Daftarnya dibuka di dalam <dialog> lewat Modal, bukan dropdown rakitan
//    sendiri. Perangkap fokus, tombol Esc, dan pengembalian fokus sudah jadi
//    bawaan elemen itu — dan <select> asli tidak bisa memuat titik status.

import { useMemo, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Modal, StatusDot, cx } from './ui.jsx';

/**
 * Ringkas kesehatan satu model jadi warna titik dan satu keterangan pendek.
 *
 * "Siap" hanya diberikan pada model yang PERNAH berhasil dipanggil. Gateway
 * mendaftarkan semua model apa adanya, termasuk yang kreditnya habis, jadi
 * menandai semua yang terdaftar sebagai hijau berarti menjanjikan sesuatu yang
 * tidak bisa dibuktikan sampai model itu benar-benar dicoba.
 */
export function modelState(entry) {
  if (!entry) return { tone: 'todo', label: 'belum diketahui' };
  if (entry.inCatalog === false) return { tone: 'missing', label: 'tidak ada di katalog' };
  if (entry.cooling) return { tone: 'cooling', label: `sedang dingin ~${entry.coolingSeconds}s` };
  if (entry.fails && !entry.oks) return { tone: 'cooling', label: 'terakhir dicoba gagal' };
  if (entry.oks) return { tone: 'ready', label: `terpakai ${entry.oks}x tanpa masalah` };
  return { tone: 'todo', label: 'terdaftar, belum pernah dipakai' };
}

const providerOf = (m) => (m.includes('/') ? m.slice(0, m.indexOf('/')) : 'lain');

export default function ModelPicker({
  value = null,
  onChange,
  models = [],
  fallbackTo = '',
  fallbackLabel = 'Ikut bawaan',
  fallbackHint = '',
  disabled = false,
  title = 'Pilih model',
  note = '',
  compact = false,
  id
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');

  const byId = useMemo(() => new Map(models.map((m) => [m.model, m])), [models]);

  // Yang benar-benar akan dipakai: pilihan eksplisit, atau model bawaan tier ini.
  const shown = value || fallbackTo;
  const state = modelState(byId.get(shown));

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const hit = needle ? models.filter((m) => m.model.toLowerCase().includes(needle)) : models;
    const map = new Map();
    for (const m of hit) {
      const key = m.provider || providerOf(m.model);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(m);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [models, q]);

  function pick(next) {
    setOpen(false);
    setQ('');
    if (next !== value) onChange?.(next);
  }

  return (
    <>
      <button
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="dialog"
        className={cx(
          'btn',
          compact ? 'btn-quiet !gap-1.5 !px-2 !py-1 !text-[0.7rem]' : 'btn-ghost w-full !justify-between'
        )}
        onClick={() => setOpen(true)}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <StatusDot status={state.tone} size={7} />
          <span className="truncate font-mono text-[0.72rem]">{shown || 'belum ada model'}</span>
          {!value && !compact && <span className="shrink-0 text-[0.68rem] text-faint">({fallbackLabel})</span>}
        </span>
        <ChevronDown size={13} className="shrink-0 opacity-70" />
      </button>

      <Modal open={open} onClose={() => setOpen(false)} title={title} width={560}>
        {note && <p className="mb-3 text-xs leading-relaxed text-muted">{note}</p>}

        <div className="relative">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input
            className="field !pl-8"
            placeholder="Cari model atau penyedia…"
            value={q}
            autoFocus
            onChange={(e) => setQ(e.target.value)}
          />
        </div>

        <div className="mt-3 max-h-[52vh] space-y-4 overflow-y-auto pr-1">
          <Row
            selected={!value}
            label={fallbackLabel}
            sub={fallbackHint || (fallbackTo ? `sekarang: ${fallbackTo}` : '')}
            tone={modelState(byId.get(fallbackTo)).tone}
            mono={false}
            onPick={() => pick(null)}
          />

          {groups.map(([provider, list]) => (
            <div key={provider}>
              <p className="eyebrow mb-1.5">{provider}</p>
              <div className="space-y-1">
                {list.map((m) => {
                  const st = modelState(m);
                  return (
                    <Row
                      key={m.model}
                      selected={value === m.model}
                      label={m.model}
                      sub={st.label + (m.lastError ? ` · ${m.lastError.slice(0, 90)}` : '')}
                      tone={st.tone}
                      onPick={() => pick(m.model)}
                    />
                  );
                })}
              </div>
            </div>
          ))}

          {!groups.length && (
            <p className="py-6 text-center text-xs text-muted">
              Tidak ada model yang cocok dengan “{q}”.
            </p>
          )}
        </div>
      </Modal>
    </>
  );
}

function Row({ selected, label, sub, tone, mono = true, onPick }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onPick}
      className={cx(
        'flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
        // Terpilih ditandai warna DAN centang, bukan warna saja.
        selected ? 'border-accent bg-[var(--accent-soft)]' : 'border-line hover:bg-raised'
      )}
      style={{ minHeight: '2.25rem' }}
    >
      <StatusDot status={tone} size={8} />
      <span className="min-w-0 flex-1">
        <span className={cx('block truncate text-sm', mono && 'font-mono !text-[0.78rem]')}>{label}</span>
        {sub && <span className="mt-0.5 block truncate text-[0.68rem] text-faint">{sub}</span>}
      </span>
      {selected && <Check size={14} className="shrink-0 text-accent" />}
    </button>
  );
}
