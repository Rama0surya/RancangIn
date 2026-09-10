import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FolderPlus, Sparkles } from 'lucide-react';
import { get, post, subscribe } from '../lib/api.js';
import { relativeTime, compactNumber } from '../lib/format.js';
import { Spinner, EmptyState, Modal, Field, ErrorNote } from '../components/ui.jsx';
import PrinciplesPanel from '../components/PrinciplesPanel.jsx';

function StatStrip() {
  const [stats, setStats] = useState(null);

  // Penghitung hidup lewat SSE, seperti di aplikasi rujukan.
  useEffect(() => subscribe('/api/stats-stream', { stats: setStats }), []);

  const items = [
    ['Plan', stats?.plans],
    ['Dokumen', stats?.docs],
    ['Task', stats?.tasks],
    ['Task selesai', stats?.tasks_done]
  ];

  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-baseline gap-1.5">
          <span className="font-mono text-sm font-semibold tabular-nums">
            {value === undefined ? '—' : compactNumber(value)}
          </span>
          <span className="text-xs text-muted">{label}</span>
        </div>
      ))}
    </div>
  );
}

function PlanCard({ plan }) {
  const stagePct = Math.round((plan.lockedStages / plan.totalStages) * 100);
  const taskPct = plan.taskCount ? Math.round((plan.taskDone / plan.taskCount) * 100) : 0;

  return (
    <Link
      to={`/plans/${plan.id}/tahap`}
      className="card group flex flex-col p-4 transition-colors hover:border-accent"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-medium leading-snug">{plan.name}</h3>
        <ArrowRight size={15} className="mt-0.5 shrink-0 text-faint transition-colors group-hover:text-accent" />
      </div>

      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">{plan.idea}</p>

      <div className="mt-4 space-y-2">
        <div>
          <div className="mb-1 flex justify-between text-[0.68rem] text-faint">
            <span>Tahap terkunci</span>
            <span className="font-mono tabular-nums">
              {plan.lockedStages}/{plan.totalStages}
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-raised">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${stagePct}%` }} />
          </div>
        </div>

        {plan.taskCount > 0 && (
          <div>
            <div className="mb-1 flex justify-between text-[0.68rem] text-faint">
              <span>Task selesai</span>
              <span className="font-mono tabular-nums">
                {plan.taskDone}/{plan.taskCount}
              </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-raised">
              <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${taskPct}%` }} />
            </div>
          </div>
        )}
      </div>

      <p className="mt-3 text-[0.68rem] text-faint">Diperbarui {relativeTime(plan.updatedAt)}</p>
    </Link>
  );
}

export default function Home() {
  const [workspaceId, setWorkspaceId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [wsName, setWsName] = useState('');
  const [wsError, setWsError] = useState('');

  const workspaces = useQuery({ queryKey: ['workspaces'], queryFn: () => get('/api/workspaces') });

  const plansQuery = useQuery({
    queryKey: ['plans', workspaceId],
    queryFn: () => get(workspaceId ? `/api/plans?workspaceId=${workspaceId}` : '/api/plans')
  });

  const list = workspaces.data?.workspaces || [];
  const activeId = workspaceId || plansQuery.data?.workspace?.id;
  // Dari /api/workspaces kalau ada; kalau tidak, dari payload daftar plan.
  const ws = list.find((w) => w.id === activeId) || plansQuery.data?.workspace || null;

  async function createWorkspace(e) {
    e.preventDefault();
    setWsError('');
    try {
      const { workspace } = await post('/api/workspaces', { name: wsName });
      await workspaces.refetch();
      setWorkspaceId(workspace.id);
      setCreating(false);
      setWsName('');
    } catch (err) {
      setWsError(err.message);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Plan kamu</h1>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted">
            Setiap plan berjalan lewat sebelas tahap yang tidak bisa dilompati, lalu pecah jadi fitur, task,
            dan roadmap yang siap dieksekusi coding agent.
          </p>
        </div>
        <StatStrip />
      </div>

      {ws && (
        <PrinciplesPanel
          workspaceId={ws.id}
          workspaceName={ws.name}
          principles={ws.principles || ''}
          bisaUbah={ws.member_role ? ws.member_role === 'owner' : true}
        />
      )}

      {list.length > 1 && (
        <div className="mt-6 flex flex-wrap items-center gap-1.5">
          {list.map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => setWorkspaceId(w.id)}
              className={
                activeId === w.id
                  ? 'chip !border-accent !bg-accent-soft !text-accent'
                  : 'chip hover:!text-ink'
              }
            >
              {w.name}
              <span className="opacity-60">{w.plan_count}</span>
            </button>
          ))}
          <button type="button" className="btn btn-quiet !py-1 !text-xs" onClick={() => setCreating(true)}>
            <FolderPlus size={13} />
            Workspace baru
          </button>
        </div>
      )}

      <div className="mt-6">
        {plansQuery.isLoading ? (
          <Spinner />
        ) : plansQuery.data?.plans?.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {plansQuery.data.plans.map((p) => (
              <PlanCard key={p.id} plan={p} />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Sparkles}
            title="Belum ada plan di sini"
            body="Tulis ide kamu satu paragraf. Tahap pertama justru bertugas membongkar apa yang belum kamu putuskan, bukan langsung menulis dokumen."
          >
            <Link to="/plan" className="btn btn-primary">
              Mulai plan pertama
            </Link>
          </EmptyState>
        )}
      </div>

      {list.length <= 1 && plansQuery.data?.plans?.length > 0 && (
        <button type="button" className="btn btn-quiet mt-4 !text-xs" onClick={() => setCreating(true)}>
          <FolderPlus size={13} />
          Buat workspace terpisah
        </button>
      )}

      <Modal open={creating} onClose={() => setCreating(false)} title="Workspace baru">
        <form onSubmit={createWorkspace} className="space-y-4">
          <Field label="Nama workspace" hint="Misalnya nama klien atau nama produk." htmlFor="ws">
            <input id="ws" className="field" required value={wsName} onChange={(e) => setWsName(e.target.value)} />
          </Field>
          <ErrorNote>{wsError}</ErrorNote>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Buat
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
