import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Moon, Plus, Sun, Monitor, LogOut, Terminal } from 'lucide-react';
import { useAuth } from '../lib/auth.jsx';
import { readTheme, applyTheme } from '../lib/api.js';
import { cx } from './ui.jsx';

const THEMES = [
  { id: 'light', icon: Sun, label: 'Terang' },
  { id: 'dark', icon: Moon, label: 'Gelap' },
  { id: 'system', icon: Monitor, label: 'Ikut sistem' }
];

function ThemeToggle() {
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const current = THEMES.findIndex((t) => t.id === theme);
  const next = THEMES[(current + 1) % THEMES.length];
  const Icon = THEMES[current === -1 ? 2 : current].icon;

  return (
    <button
      type="button"
      className="btn btn-quiet btn-icon"
      onClick={() => setTheme(next.id)}
      title={`Tema: ${THEMES[current === -1 ? 2 : current].label} — klik untuk ${next.label.toLowerCase()}`}
      aria-label="Ganti tema"
    >
      <Icon size={15} />
    </button>
  );
}

export default function Layout() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();

  const navClass = ({ isActive }) =>
    cx(
      'rounded-lg px-2.5 py-1.5 text-sm transition-colors',
      isActive ? 'bg-raised font-medium text-ink' : 'text-muted hover:text-ink'
    );

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur">
        <div className="mx-auto flex h-14 w-full max-w-[1600px] items-center gap-3 px-4">
          <Link to="/" className="flex items-center gap-2 py-1.5 pr-2 font-semibold tracking-tight">
            <span className="grid h-6 w-6 place-items-center rounded-md bg-accent text-[0.7rem] font-bold text-on-accent">
              R
            </span>
            Rancang
          </Link>

          <nav className="flex items-center gap-0.5">
            <NavLink to="/" end className={navClass}>
              Plan
            </NavLink>
            <NavLink to="/settings" className={navClass}>
              Setelan
            </NavLink>
            {user?.role === 'admin' && (
              <NavLink to="/admin" className={navClass}>
                Admin
              </NavLink>
            )}
          </nav>

          <div className="ml-auto flex items-center gap-1.5">
            <Link to="/plan" className="btn btn-primary">
              <Plus size={15} />
              Plan baru
            </Link>
            <ThemeToggle />
            <Link to="/cli-auth" className="btn btn-quiet btn-icon" title="Hubungkan CLI" aria-label="Hubungkan CLI">
              <Terminal size={15} />
            </Link>
            <button
              type="button"
              className="btn btn-quiet btn-icon"
              title={`Keluar dari ${user?.email}`}
              aria-label="Keluar"
              onClick={async () => {
                await signOut();
                navigate('/sign-in');
              }}
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </main>
    </div>
  );
}
