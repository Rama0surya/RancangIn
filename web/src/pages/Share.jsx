import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api.js';
import { DOC_LABEL, TASK_STATUS } from '../lib/doc.js';
import { relativeTime } from '../lib/format.js';
import Markdown from '../components/Markdown.jsx';
import { Spinner, Tabs, StatusDot, FullPageMessage, cx } from '../components/ui.jsx';

export default function Share() {
  const { slug } = useParams();
  const [tab, setTab] = useState('');

  const query = useQuery({
    queryKey: ['share', slug],
    queryFn: () => get(`/api/share/${slug}`),
    retry: false
  });

  if (query.isLoading) return <Spinner label="Memuat…" />;
  if (query.isError) {
    return <FullPageMessage title="Tautan tidak berlaku" body="Tautan berbagi ini sudah dimatikan pemiliknya atau tidak pernah ada." />;
  }

  const { plan, docs, features, tasks } = query.data;
  const paths = Object.keys(docs);
  const active = tab || paths[0];

  const done = tasks.filter((t) => t.status === 'done').length;

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto w-full max-w-4xl px-4 py-5">
          <div className="flex items-center gap-2 text-xs text-faint">
            <span className="grid h-5 w-5 place-items-center rounded bg-accent text-[0.6rem] font-bold text-on-accent">
              R
            </span>
            Dibagikan lewat Rancang · hanya baca
          </div>
          <h1 className="mt-2 text-xl font-semibold tracking-tight">{plan.name}</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">{plan.idea}</p>
          <p className="mt-2 flex flex-wrap gap-x-3 text-[0.68rem] text-faint">
            <span>{features.length} fitur</span>
            <span>
              {done}/{tasks.length} task selesai
            </span>
            <span>diperbarui {relativeTime(plan.updatedAt)}</span>
          </p>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl px-4 py-6">
        {tasks.length > 0 && (
          <section className="mb-6">
            <h2 className="mb-2.5 text-sm font-semibold">Task</h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {TASK_STATUS.map((s) => {
                const group = tasks.filter((t) => t.status === s.id);
                if (!group.length) return null;
                return (
                  <div key={s.id} className="card p-3">
                    <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                      <StatusDot status={s.id} size={6} />
                      {s.label}
                      <span className="ml-auto font-mono text-[0.65rem] text-faint">{group.length}</span>
                    </p>
                    <ul className="space-y-1">
                      {group.map((t) => (
                        <li key={t.id} className="flex gap-2 text-[0.7rem] leading-snug">
                          <span className="font-mono font-semibold text-accent">{t.code}</span>
                          <span className={cx(t.status === 'done' && 'text-muted line-through')}>{t.title}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {paths.length > 0 && (
          <>
            <Tabs
              tabs={paths.map((p) => ({ id: p, label: DOC_LABEL[p] || p }))}
              active={active}
              onChange={setTab}
            />
            <div className="card mt-5 p-5">
              <Markdown>{docs[active]}</Markdown>
            </div>
          </>
        )}
      </main>

      <footer className="border-t border-line py-6 text-center text-xs text-faint">
        Dibuat dengan Rancang — dari ide jadi PRD, task, dan roadmap.
      </footer>
    </div>
  );
}
