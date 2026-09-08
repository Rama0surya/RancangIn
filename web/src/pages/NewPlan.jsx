import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Loader2, PenLine, Sparkles } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { Field, ErrorNote, cx } from '../components/ui.jsx';

const CONTOH =
  'Aplikasi kasir buat warung kopi punya sepupu saya. Dia sekarang catat pesanan di buku tulis dan sering salah hitung stok. Yang dia butuh: catat pesanan, tahu stok bahan masih berapa, dan lihat penjualan hari ini. Dipakai satu kasir di satu gerai.';

const STEPS = ['Input ide', 'Preferensi teknologi', 'Interogasi'];

function Stepper({ active }) {
  return (
    <ol className="mb-7 flex flex-wrap items-center gap-x-3 gap-y-2">
      {STEPS.map((label, i) => (
        <li key={label} className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span
              className={cx(
                'h-1.5 w-1.5 rounded-full',
                i < active ? 'bg-ok' : i === active ? 'bg-accent' : 'bg-line'
              )}
            />
            <span className={cx('eyebrow', i === active ? '!text-ink' : i < active ? '!text-muted' : '')}>{label}</span>
          </span>
          {i < STEPS.length - 1 && <span className="h-px w-8 bg-line" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Kartu pilihan gaya interogasi.
 *
 * Pilihan ini menentukan bentuk SELURUH interogasi, bukan hanya bagian teknologinya:
 * "Biarkan AI pilih" menghasilkan form berpandu dengan saran jawaban, "Pilih sendiri"
 * menghasilkan tanya jawab bebas untuk yang sudah tahu persis apa yang dia mau.
 */
function ModeCard({ icon: Icon, title, body, detail, active, onSelect }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={cx(
        'card flex flex-col p-4 text-left transition-colors',
        active ? 'border-accent ring-1 ring-accent' : 'hover:border-line-strong'
      )}
    >
      <span
        className={cx(
          'grid h-8 w-8 place-items-center rounded-lg',
          active ? 'bg-accent text-on-accent' : 'bg-raised text-muted'
        )}
      >
        <Icon size={15} />
      </span>
      <span className="mt-2.5 text-sm font-semibold">{title}</span>
      <span className="mt-1 text-xs leading-relaxed text-muted">{body}</span>
      <span className="mt-2.5 border-t border-line pt-2 text-[0.68rem] leading-relaxed text-faint">{detail}</span>
    </button>
  );
}

export default function NewPlan() {
  const navigate = useNavigate();
  const workspaces = useQuery({ queryKey: ['workspaces'], queryFn: () => get('/api/workspaces') });

  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [idea, setIdea] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const [mode, setMode] = useState('form');
  const [stackNote, setStackNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const list = workspaces.data?.workspaces || [];

  function next(e) {
    e.preventDefault();
    if (!idea.trim()) return setError('Tulis dulu idenya, satu paragraf cukup.');
    setError('');
    setStep(1);
  }

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const { plan } = await post('/api/plans', {
        name: name.trim() || undefined,
        idea: idea.trim(),
        workspaceId: workspaceId || undefined,
        interviewMode: mode,
        stackNote: mode === 'esai' ? stackNote.trim() : ''
      });
      navigate(`/plans/${plan.id}/tahap`, { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8">
      <Link to="/" className="btn btn-quiet -ml-2 mb-4 !text-xs">
        <ArrowLeft size={14} />
        Semua plan
      </Link>

      <Stepper active={step} />

      {step === 0 ? (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">Mau bikin apa?</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted">
            Tulis idenya seadanya, tidak perlu rapi. Yang penting masalahnya, siapa yang memakai, dan apa yang
            dia lakukan sekarang tanpa aplikasi ini.
          </p>

          <form onSubmit={next} className="card mt-6 space-y-5 p-5">
            <Field label="Ide" htmlFor="idea">
              <textarea
                id="idea"
                className="field min-h-40"
                placeholder={CONTOH}
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                autoFocus
                required
              />
            </Field>

            <button
              type="button"
              className="btn btn-quiet -mt-2 !text-xs"
              onClick={() => setIdea(CONTOH)}
              disabled={Boolean(idea)}
            >
              Isi dengan contoh
            </button>

            <Field label="Nama plan" hint="Opsional. Kalau kosong, diambil dari kalimat pertama idenya." htmlFor="nm">
              <input
                id="nm"
                className="field"
                placeholder="Kasir Warung Kopi"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>

            {list.length > 1 && (
              <Field label="Workspace" htmlFor="ws">
                <select id="ws" className="field" value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}>
                  <option value="">{list[0].name} (bawaan)</option>
                  {list.slice(1).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}

            <ErrorNote>{error}</ErrorNote>

            <div className="flex justify-end">
              <button type="submit" className="btn btn-primary">
                Lanjut
                <ArrowRight size={15} />
              </button>
            </div>
          </form>
        </>
      ) : (
        <>
          <h1 className="text-2xl font-semibold tracking-tight">Preferensi teknologi</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted">
            Udah punya pilihan tech stack, atau mau AI yang tentuin? Jawabanmu menentukan cara interogasi
            berjalan.
          </p>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <ModeCard
              icon={Sparkles}
              title="Biarkan AI pilih"
              body="AI rekomendasiin stack yang paling cocok buat project kamu."
              detail="Interogasi berbentuk form: satu pertanyaan satu kolom, dengan saran jawaban yang tinggal diklik."
              active={mode === 'form'}
              onSelect={() => setMode('form')}
            />
            <ModeCard
              icon={PenLine}
              title="Pilih sendiri"
              body="Kamu tentuin teknologi yang mau dipakai."
              detail="Interogasi berbentuk esai: model bertanya, kamu menjawab bebas dalam satu kolom."
              active={mode === 'esai'}
              onSelect={() => setMode('esai')}
            />
          </div>

          {mode === 'esai' && (
            <div className="card mt-3 p-5">
              <Field
                label="Teknologi yang kamu mau pakai"
                hint="Opsional — bisa diisi nanti saat interogasi. Kalau diisi, ini jadi batasan keras di tahap Stack, bukan sekadar saran."
                htmlFor="stack"
              >
                <textarea
                  id="stack"
                  className="field"
                  rows={3}
                  placeholder="Next.js + Postgres, deploy di VPS sendiri. Jangan pakai Firebase."
                  value={stackNote}
                  onChange={(e) => setStackNote(e.target.value)}
                />
              </Field>
            </div>
          )}

          <div className="mt-4">
            <ErrorNote>{error}</ErrorNote>
          </div>

          <div className="mt-4 flex items-center gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(0)} disabled={busy}>
              <ArrowLeft size={15} />
              Kembali
            </button>
            <button type="button" className="btn btn-primary ml-auto" onClick={submit} disabled={busy}>
              {busy && <Loader2 size={15} className="animate-spin" />}
              Buat plan
              <ArrowRight size={15} />
            </button>
          </div>

          <p className="mt-3 text-center text-xs text-faint">
            Begitu plan dibuat, interogasi langsung berjalan sendiri.
          </p>
        </>
      )}
    </div>
  );
}
