import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { Field, ErrorNote, Spinner, FullPageMessage } from '../components/ui.jsx';

export default function SignUp() {
  const { user, loading, config, signUp } = useAuth();
  const navigate = useNavigate();

  const [form, setForm] = useState({ name: '', email: '', password: '', invite: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Spinner />;
  if (user) return <Navigate to="/" replace />;

  if (!config?.allowSignup) {
    return (
      <FullPageMessage
        title="Pendaftaran ditutup"
        body="Server ini tidak menerima pendaftaran baru. Minta pemilik server membuatkan akun untukmu."
        actionLabel="Ke halaman masuk"
        actionTo="/sign-in"
      />
    );
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await signUp(form);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-6 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-7 text-center">
          <span className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-xl bg-accent text-sm font-bold text-on-accent">
            R
          </span>
          <h1 className="text-lg font-semibold tracking-tight">Buat akun</h1>
          <p className="mt-1 text-sm text-muted">
            {config.firstRun ? 'Kamu pengguna pertama di server ini.' : 'Satu akun untuk semua plan kamu.'}
          </p>
        </div>

        {config.firstRun && (
          <div className="mb-4 flex gap-2.5 rounded-lg border border-line bg-raised px-3 py-2.5 text-xs leading-relaxed text-muted">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-ok" />
            <span>
              Akun pertama otomatis jadi <strong className="text-ink">admin</strong>. Setelah ini, setel{' '}
              <code className="rounded bg-surface px-1">ALLOW_SIGNUP=false</code> di <code className="rounded bg-surface px-1">.env</code>{' '}
              supaya orang lain tidak bisa mendaftar.
            </span>
          </div>
        )}

        <form onSubmit={submit} className="card space-y-4 p-5">
          <Field label="Nama" htmlFor="name">
            <input id="name" className="field" autoComplete="name" value={form.name} onChange={set('name')} />
          </Field>

          <Field label="Email" htmlFor="email">
            <input
              id="email"
              type="email"
              className="field"
              autoComplete="username"
              required
              value={form.email}
              onChange={set('email')}
            />
          </Field>

          <Field label="Kata sandi" hint="Minimal 8 karakter." htmlFor="password">
            <input
              id="password"
              type="password"
              className="field"
              autoComplete="new-password"
              required
              minLength={8}
              value={form.password}
              onChange={set('password')}
            />
          </Field>

          {config.needsInvite && (
            <Field label="Kode undangan" hint="Diberikan pemilik server." htmlFor="invite">
              <input id="invite" className="field" required value={form.invite} onChange={set('invite')} />
            </Field>
          )}

          <ErrorNote>{error}</ErrorNote>

          <button type="submit" className="btn btn-primary w-full justify-center" disabled={busy}>
            {busy && <Loader2 size={15} className="animate-spin" />}
            Daftar
          </button>
        </form>

        {!config.firstRun && (
          <p className="mt-4 text-center text-sm text-muted">
            Sudah punya akun?{' '}
            <Link to="/sign-in" className="text-accent underline underline-offset-2">
              Masuk
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
