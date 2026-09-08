import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { Field, ErrorNote, Spinner } from '../components/ui.jsx';

export default function SignIn() {
  const { user, loading, config, signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Spinner />;
  if (user) return <Navigate to={location.state?.from || '/'} replace />;
  // Server yang belum punya akun sama sekali langsung diarahkan ke pendaftaran.
  if (config?.firstRun) return <Navigate to="/sign-up" replace />;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await signIn(email, password);
      navigate(location.state?.from || '/', { replace: true });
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
          <h1 className="text-lg font-semibold tracking-tight">Masuk ke Rancang</h1>
          <p className="mt-1 text-sm text-muted">Dari ide jadi PRD, task, dan roadmap.</p>
        </div>

        <form onSubmit={submit} className="card space-y-4 p-5">
          <Field label="Email" htmlFor="email">
            <input
              id="email"
              type="email"
              className="field"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>

          <Field label="Kata sandi" htmlFor="password">
            <input
              id="password"
              type="password"
              className="field"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>

          <ErrorNote>{error}</ErrorNote>

          <button type="submit" className="btn btn-primary w-full justify-center" disabled={busy}>
            {busy && <Loader2 size={15} className="animate-spin" />}
            Masuk
          </button>
        </form>

        {config?.allowSignup && (
          <p className="mt-4 text-center text-sm text-muted">
            Belum punya akun?{' '}
            <Link to="/sign-up" className="text-accent underline underline-offset-2">
              Daftar
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
