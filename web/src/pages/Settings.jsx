import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { get, post, del } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { relativeTime, credits } from '../lib/format.js';
import { Field, Modal, Spinner, CopyButton } from '../components/ui.jsx';

function Section({ title, description, children }) {
  return (
    <section className="card p-5">
      <h2 className="text-sm font-semibold">{title}</h2>
      {description && <p className="mt-1 text-xs leading-relaxed text-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function Settings() {
  const { user } = useAuth();
  const qc = useQueryClient();

  const [naming, setNaming] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [freshToken, setFreshToken] = useState('');

  const tokens = useQuery({ queryKey: ['cli-tokens'], queryFn: () => get('/api/auth/cli-tokens') });
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => get('/api/usage') });
  const health = useQuery({ queryKey: ['health'], queryFn: () => get('/api/health') });

  async function createToken(e) {
    e.preventDefault();
    try {
      const { token } = await post('/api/auth/cli-tokens', { name: tokenName || 'CLI' });
      setFreshToken(token);
      setTokenName('');
      setNaming(false);
      qc.invalidateQueries({ queryKey: ['cli-tokens'] });
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Setelan</h1>

      <Section title="Akun">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="label">Nama</dt>
            <dd className="mt-0.5">{user?.name || '—'}</dd>
          </div>
          <div>
            <dt className="label">Email</dt>
            <dd className="mt-0.5 break-all">{user?.email}</dd>
          </div>
          <div>
            <dt className="label">Peran</dt>
            <dd className="mt-0.5">{user?.role === 'admin' ? 'Admin' : 'Pengguna'}</dd>
          </div>
        </dl>
      </Section>

      <Section
        title="Token CLI"
        description="Dipakai perintah rancang di terminal. Cara paling aman adalah menjalankan `rancang login`, yang memakai alur kode perangkat. Token manual di bawah ini berguna untuk CI atau skrip."
      >
        {tokens.isLoading ? (
          <Spinner />
        ) : tokens.data?.tokens?.length ? (
          <ul className="divide-y divide-[var(--line)]">
            {tokens.data.tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-2.5">
                <KeyRound size={14} className="shrink-0 text-faint" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{t.name || 'CLI'}</p>
                  <p className="text-[0.68rem] text-faint">
                    dibuat {relativeTime(t.created_at)}
                    {t.last_used_at ? ` · terakhir dipakai ${relativeTime(t.last_used_at)}` : ' · belum pernah dipakai'}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-quiet btn-icon"
                  aria-label="Cabut token"
                  onClick={async () => {
                    if (!confirm(`Cabut token "${t.name}"? Perangkat yang memakainya langsung kehilangan akses.`)) return;
                    await del(`/api/auth/cli-tokens/${t.id}`);
                    qc.invalidateQueries({ queryKey: ['cli-tokens'] });
                    toast.success('Token dicabut');
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted">Belum ada token.</p>
        )}

        <button type="button" className="btn btn-ghost mt-3" onClick={() => setNaming(true)}>
          <Plus size={14} />
          Buat token baru
        </button>
      </Section>

      <Section title="Model yang dipakai" description="Rantai model diatur lewat .env. Kalau model utama sedang bermasalah, permintaan otomatis jatuh ke cadangan berikutnya.">
        {health.isLoading ? (
          <Spinner />
        ) : (
          <div className="space-y-1.5 text-sm">
            {Object.entries(health.data?.llm?.tierReady || {}).map(([tier, ready]) => (
              <div key={tier} className="flex items-center gap-2">
                <span className="w-20 text-xs text-muted">{tier}</span>
                <span className={ready > 0 ? 'text-ok' : 'text-bad'}>
                  {ready > 0 ? `${ready} model siap` : 'tidak ada model siap'}
                </span>
              </div>
            ))}
            <p className="pt-2 text-[0.68rem] text-faint">
              Gateway: <code className="rounded bg-raised px-1">{health.data?.llm?.gateway}</code> ·{' '}
              {health.data?.llm?.catalog?.size || 0} model di katalog
            </p>
          </div>
        )}
      </Section>

      <Section title="Pemakaian" description="Dihitung dari setiap panggilan model, termasuk yang gagal dan dialihkan ke cadangan.">
        {usage.isLoading ? (
          <Spinner />
        ) : usage.data?.byModel?.length ? (
          <>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted">
                  <th className="pb-2 font-medium">Model</th>
                  <th className="pb-2 text-right font-medium">Panggilan</th>
                  <th className="pb-2 text-right font-medium">Token prompt</th>
                  <th className="pb-2 text-right font-medium">Kredit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {usage.data.byModel.map((m) => (
                  <tr key={m.model}>
                    <td className="py-1.5 font-mono text-[0.7rem]">{m.model}</td>
                    <td className="py-1.5 text-right tabular-nums">{m.calls}</td>
                    <td className="py-1.5 text-right tabular-nums">{m.prompt_tokens.toLocaleString('id')}</td>
                    <td className="py-1.5 text-right tabular-nums">{credits(m.credits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-[0.68rem] text-faint">
              Total {usage.data.totals.calls} panggilan · {credits(usage.data.totals.credits)} kredit
            </p>
          </>
        ) : (
          <p className="text-xs text-muted">Belum ada panggilan model.</p>
        )}
      </Section>

      <Modal open={naming} onClose={() => setNaming(false)} title="Token CLI baru">
        <form onSubmit={createToken} className="space-y-4">
          <Field label="Nama" hint="Supaya kamu tahu perangkat mana yang memakainya." htmlFor="tn">
            <input
              id="tn"
              className="field"
              placeholder="Laptop kerja"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setNaming(false)}>
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Buat
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(freshToken)} onClose={() => setFreshToken('')} title="Simpan token ini sekarang" width={560}>
        <p className="text-sm leading-relaxed text-muted">
          Server hanya menyimpan hash-nya, jadi nilai ini tidak bisa ditampilkan lagi setelah kamu menutup kotak ini.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <input readOnly value={freshToken} className="field font-mono !text-xs" onFocus={(e) => e.target.select()} />
          <CopyButton text={freshToken} className="!border !border-line shrink-0" />
        </div>
        <p className="mt-3 text-xs text-muted">
          Pakai lewat variabel lingkungan: <code className="rounded bg-raised px-1">RANCANG_TOKEN=…</code>
        </p>
      </Modal>
    </div>
  );
}
