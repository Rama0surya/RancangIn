import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { RefreshCw } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { relativeTime, credits, compactNumber } from '../lib/format.js';
import { Spinner, StatusDot, cx } from '../components/ui.jsx';

function Stat({ label, value }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 font-mono text-xl font-semibold tabular-nums">{compactNumber(value)}</p>
    </div>
  );
}

export default function Admin() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['admin'], queryFn: () => get('/api/admin/overview') });

  if (query.isLoading) return <Spinner />;
  if (query.isError) return <p className="p-8 text-sm text-bad">{query.error.message}</p>;

  const { stats, users, usage, tiers, catalog, recentPlans } = query.data;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={async () => {
            await post('/api/admin/refresh-catalog', {});
            qc.invalidateQueries({ queryKey: ['admin'] });
            toast.success('Katalog model disegarkan');
          }}
        >
          <RefreshCw size={14} />
          Segarkan katalog model
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Pengguna" value={stats.users} />
        <Stat label="Plan" value={stats.plans} />
        <Stat label="Dokumen" value={stats.docs} />
        <Stat label="Task" value={stats.tasks} />
        <Stat label="Task selesai" value={stats.tasks_done} />
      </div>

      <section>
        <h2 className="mb-3 text-sm font-semibold">
          Kesehatan model
          <span className="ml-2 font-normal text-xs text-faint">
            {catalog.loaded ? `${catalog.size} model di katalog` : `katalog gagal dibaca — ${catalog.error}`}
          </span>
        </h2>

        <div className="grid gap-3 lg:grid-cols-3">
          {Object.entries(tiers).map(([tier, models]) => (
            <div key={tier} className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{tier}</p>
              <ul className="mt-2.5 space-y-2">
                {models.map((m) => (
                  <li key={m.model} className="text-xs">
                    <div className="flex items-center gap-1.5">
                      <StatusDot
                        status={m.inCatalog === false ? 'failed' : m.cooling ? 'doing' : 'done'}
                        size={6}
                      />
                      <span className={cx('font-mono', m.inCatalog === false && 'line-through opacity-60')}>
                        {m.model}
                      </span>
                    </div>
                    <p className="mt-0.5 pl-3 text-[0.65rem] text-faint">
                      {m.inCatalog === false
                        ? 'tidak ada di katalog'
                        : m.cooling
                          ? `didinginkan ${m.coolingSeconds}s — ${m.lastError.slice(0, 70)}`
                          : `${m.oks} sukses · ${m.fails} gagal`}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-semibold">
          Pemakaian model
          <span className="ml-2 font-normal text-xs text-faint">
            {usage.totals.calls} panggilan · {credits(usage.totals.credits)} kredit ·{' '}
            {Number(usage.totals.prompt_tokens).toLocaleString('id')} token prompt
          </span>
        </h2>

        <div className="card overflow-x-auto p-4">
          <table className="w-full min-w-xl text-xs">
            <thead>
              <tr className="text-left text-muted">
                <th className="pb-2 font-medium">Model</th>
                <th className="pb-2 text-right font-medium">Panggilan</th>
                <th className="pb-2 text-right font-medium">Token prompt</th>
                <th className="pb-2 text-right font-medium">Token jawaban</th>
                <th className="pb-2 text-right font-medium">Kredit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {usage.byModel.map((m) => (
                <tr key={m.model}>
                  <td className="py-1.5 font-mono text-[0.7rem]">{m.model}</td>
                  <td className="py-1.5 text-right tabular-nums">{m.calls}</td>
                  <td className="py-1.5 text-right tabular-nums">{Number(m.prompt_tokens).toLocaleString('id')}</td>
                  <td className="py-1.5 text-right tabular-nums">{Number(m.completion_tokens).toLocaleString('id')}</td>
                  <td className="py-1.5 text-right tabular-nums">{credits(m.credits)}</td>
                </tr>
              ))}
              {!usage.byModel.length && (
                <tr>
                  <td colSpan={5} className="py-4 text-center text-muted">
                    Belum ada panggilan model.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section>
          <h2 className="mb-3 text-sm font-semibold">Pengguna</h2>
          <ul className="card divide-y divide-[var(--line)]">
            {users.map((u) => (
              <li key={u.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{u.name || u.email}</p>
                  <p className="truncate text-[0.68rem] text-faint">{u.email}</p>
                </div>
                <span className="chip !py-0 !text-[0.62rem]">{u.role}</span>
                <span className="text-[0.68rem] text-faint">{u.plan_count} plan</span>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2 className="mb-3 text-sm font-semibold">Plan terbaru</h2>
          <ul className="card divide-y divide-[var(--line)]">
            {recentPlans.map((p) => (
              <li key={p.id} className="px-4 py-2.5">
                <p className="truncate text-sm">{p.name}</p>
                <p className="text-[0.68rem] text-faint">
                  {p.workspace} · {relativeTime(p.updated_at)}
                </p>
              </li>
            ))}
            {!recentPlans.length && <li className="px-4 py-4 text-center text-xs text-muted">Belum ada plan.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
