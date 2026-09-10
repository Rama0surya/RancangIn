import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';

export const cx = (...parts) => parts.filter(Boolean).join(' ');

export function Spinner({ label = 'Memuat…', className = '' }) {
  return (
    <div className={cx('flex items-center justify-center gap-2 py-16 text-muted', className)}>
      <Loader2 size={16} className="animate-spin" />
      <span className="text-sm">{label}</span>
    </div>
  );
}

export function FullPageMessage({ title, body, actionLabel, actionTo }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">{title}</h1>
        {body && <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>}
        {actionTo && (
          <Link to={actionTo} className="btn btn-primary mt-5">
            {actionLabel}
          </Link>
        )}
      </div>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, body, children }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line px-6 py-12 text-center">
      {Icon && <Icon size={22} className="mb-3 text-faint" />}
      <p className="text-sm font-medium">{title}</p>
      {body && <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted">{body}</p>}
      {children && <div className="mt-4">{children}</div>}
    </div>
  );
}

const STATUS_COLOR = {
  todo: 'var(--faint)',
  doing: 'var(--info)',
  done: 'var(--ok)',
  failed: 'var(--bad)',
  draft: 'var(--info)',
  locked: 'var(--ok)',
  accepted: 'var(--ok)',
  // Kesehatan model: siap (ok) · sedang didinginkan (warn) · hilang dari katalog (bad).
  ready: 'var(--ok)',
  cooling: 'var(--warn)',
  missing: 'var(--bad)'
};

export function StatusDot({ status, size = 8, className = '' }) {
  return (
    <span
      className={cx('inline-block shrink-0 rounded-full', className)}
      style={{ width: size, height: size, background: STATUS_COLOR[status] || 'var(--faint)' }}
      aria-hidden="true"
    />
  );
}

export function CopyButton({ text, label = 'Salin', className = '' }) {
  const [done, setDone] = useState(false);

  return (
    <button
      type="button"
      className={cx('btn btn-quiet', className)}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          toast.error('Peramban menolak akses papan klip');
        }
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
      {done ? 'Tersalin' : label}
    </button>
  );
}

/** Modal berbasis elemen <dialog> bawaan: fokus terperangkap dan Esc jalan sendiri. */
export function Modal({ open, onClose, title, children, width = 480 }) {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        // Klik di area backdrop menutup; klik di dalam kotak tidak.
        if (e.target === ref.current) onClose();
      }}
      className="m-auto rounded-xl border border-line bg-surface p-0 text-ink backdrop:bg-black/45"
      style={{ width: `min(${width}px, calc(100vw - 2rem))` }}
    >
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        <button type="button" className="btn btn-quiet btn-icon" onClick={onClose} aria-label="Tutup">
          <X size={15} />
        </button>
      </div>
      <div className="p-4">{children}</div>
    </dialog>
  );
}

export function Confirm({ open, title, body, confirmLabel = 'Hapus', onConfirm, onClose, danger = true }) {
  return (
    <Modal open={open} onClose={onClose} title={title} width={420}>
      <p className="text-sm leading-relaxed text-muted">{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Batal
        </button>
        <button
          type="button"
          className={danger ? 'btn btn-danger' : 'btn btn-primary'}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Tabs({ tabs, active, onChange, className = '' }) {
  return (
    <div className={cx('flex gap-1 overflow-x-auto border-b border-line', className)} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={active === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            'relative whitespace-nowrap px-3 py-2 text-sm transition-colors',
            active === t.id ? 'font-medium text-ink' : 'text-muted hover:text-ink'
          )}
        >
          <span className="flex items-center gap-1.5">
            {t.icon && <t.icon size={14} />}
            {t.label}
            {/* Titik berdenyut untuk pekerjaan yang jalan di balik layar — tanpa ini,
                tab yang ditinggalkan terlihat sama saja dengan tab yang menganggur. */}
            {t.busy && (
              <span
                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent"
                aria-label="sedang berjalan"
              />
            )}
            {t.count !== undefined && t.count !== null && (
              <span className="rounded bg-raised px-1.5 py-0.5 text-[0.65rem] font-semibold text-muted">{t.count}</span>
            )}
          </span>
          {active === t.id && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, htmlFor }) {
  return (
    <div>
      <label className="label mb-1.5 block" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-faint">{hint}</p>}
    </div>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return (
    <p className="rounded-lg border border-line bg-raised px-3 py-2 text-xs leading-relaxed text-bad">{children}</p>
  );
}
