import { useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  closestCorners
} from '@dnd-kit/core';
import { toast } from 'sonner';
import { CheckCircle2, CircleDashed, FileCode2, GitBranch, ListChecks, Loader2, XCircle } from 'lucide-react';
import { TASK_STATUS, TASK_STATUS_LABEL } from '../lib/doc.js';
import { relativeTime } from '../lib/format.js';
import { Modal, StatusDot, EmptyState, cx } from './ui.jsx';

const COLUMN_ICON = {
  todo: CircleDashed,
  doing: Loader2,
  done: CheckCircle2,
  failed: XCircle
};

function TaskCard({ task, featureTitle, onOpen, dragging = false }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cx(
        'card w-full p-2.5 text-left transition-colors hover:border-accent',
        dragging && 'rotate-1 shadow-lg'
      )}
    >
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-[0.68rem] font-semibold text-accent">{task.code}</span>
        {task.status === 'failed' && <span className="chip !border-bad/40 !py-0 !text-[0.6rem] !text-bad">gagal</span>}
      </div>
      <p className="mt-1 text-xs leading-snug font-medium">{task.title}</p>

      {featureTitle && <p className="mt-1.5 truncate text-[0.65rem] text-faint">{featureTitle}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.65rem] text-faint">
        {task.acceptance.length > 0 && (
          <span className="flex items-center gap-1">
            <ListChecks size={11} />
            {task.acceptance.length}
          </span>
        )}
        {task.files.length > 0 && (
          <span className="flex items-center gap-1">
            <FileCode2 size={11} />
            {task.files.length}
          </span>
        )}
        {task.deps.length > 0 && (
          <span className="flex items-center gap-1">
            <GitBranch size={11} />
            {task.deps.join(', ')}
          </span>
        )}
      </div>
    </button>
  );
}

function DraggableCard({ task, featureTitle, onOpen }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: task.id });

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      className={cx('touch-none', isDragging && 'opacity-30')}
    >
      <TaskCard task={task} featureTitle={featureTitle} onOpen={onOpen} />
    </div>
  );
}

function Column({ status, label, hint, tasks, featureName, onOpen }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const Icon = COLUMN_ICON[status];

  return (
    <div
      ref={setNodeRef}
      className={cx(
        'flex min-h-40 flex-col rounded-xl border p-2 transition-colors',
        isOver ? 'border-accent bg-accent-soft/40' : 'border-line bg-raised/40'
      )}
    >
      <div className="mb-2 flex items-center gap-1.5 px-1">
        <Icon size={13} className={status === 'doing' ? 'text-info' : status === 'done' ? 'text-ok' : status === 'failed' ? 'text-bad' : 'text-faint'} />
        <span className="text-xs font-semibold">{label}</span>
        <span className="ml-auto font-mono text-[0.65rem] tabular-nums text-faint">{tasks.length}</span>
      </div>

      <div className="flex flex-col gap-2">
        {tasks.map((t) => (
          <DraggableCard key={t.id} task={t} featureTitle={featureName(t.featureId)} onOpen={() => onOpen(t)} />
        ))}
        {tasks.length === 0 && <p className="px-1 py-4 text-center text-[0.68rem] text-faint">{hint}</p>}
      </div>
    </div>
  );
}

export default function KanbanBoard({ tasks, features, onStatusChange, onGenerate, generating }) {
  const [active, setActive] = useState(null);
  const [detail, setDetail] = useState(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const featureName = useMemo(() => {
    const map = new Map(features.map((f) => [f.id, f.title]));
    return (id) => (id ? map.get(id) : null);
  }, [features]);

  const grouped = useMemo(() => {
    const out = Object.fromEntries(TASK_STATUS.map((s) => [s.id, []]));
    for (const t of tasks) (out[t.status] || out.todo).push(t);
    return out;
  }, [tasks]);

  if (!tasks.length) {
    return (
      <EmptyState
        icon={ListChecks}
        title="Belum ada task"
        body="Task diurai langsung dari docs/03-tasks.md hasil tahap 9 — tanpa panggilan model tambahan, jadi penomoran T-xx-nya sama persis dengan yang tertulis di dokumen."
      >
        <button type="button" className="btn btn-primary" onClick={onGenerate} disabled={generating}>
          {generating && <Loader2 size={14} className="animate-spin" />}
          Urai task dari dokumen
        </button>
      </EmptyState>
    );
  }

  const activeTask = tasks.find((t) => t.id === active);

  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={(e) => setActive(e.active.id)}
        onDragEnd={({ active: a, over }) => {
          setActive(null);
          if (!over) return;
          const task = tasks.find((t) => t.id === a.id);
          if (!task || task.status === over.id) return;
          onStatusChange(task, over.id);
          toast.success(`${task.code} → ${TASK_STATUS_LABEL[over.id]}`);
        }}
        onDragCancel={() => setActive(null)}
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {TASK_STATUS.map((s) => (
            <Column
              key={s.id}
              status={s.id}
              label={s.label}
              hint={s.hint}
              tasks={grouped[s.id]}
              featureName={featureName}
              onOpen={setDetail}
            />
          ))}
        </div>

        {/* Kartu yang mengikuti kursor saat diseret. */}
        <DragOverlay dropAnimation={null}>
          {activeTask && <TaskCard task={activeTask} featureTitle={featureName(activeTask.featureId)} dragging />}
        </DragOverlay>
      </DndContext>

      <TaskDetail task={detail} featureTitle={detail ? featureName(detail.featureId) : null} onClose={() => setDetail(null)} onStatusChange={onStatusChange} />
    </>
  );
}

function TaskDetail({ task, featureTitle, onClose, onStatusChange }) {
  return (
    <Modal open={Boolean(task)} onClose={onClose} title={task ? `${task.code} — ${task.title}` : ''} width={620}>
      {task && (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {TASK_STATUS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  onStatusChange(task, s.id);
                  onClose();
                }}
                className={cx('chip transition-colors', task.status === s.id ? '!border-accent !text-accent' : 'hover:!text-ink')}
              >
                <StatusDot status={s.id} size={6} />
                {s.label}
              </button>
            ))}
          </div>

          {featureTitle && (
            <p className="text-xs text-muted">
              Fitur: <span className="text-ink">{featureTitle}</span>
            </p>
          )}

          {task.description && <p className="leading-relaxed text-muted">{task.description}</p>}

          {task.acceptance.length > 0 && (
            <section>
              <p className="eyebrow mb-1.5">Acceptance criteria</p>
              <ul className="space-y-1.5">
                {task.acceptance.map((a, i) => (
                  <li key={i} className="flex gap-2 text-xs leading-relaxed">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-faint" />
                    {a}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {task.files.length > 0 && (
            <section>
              <p className="eyebrow mb-1.5">File yang disentuh</p>
              <div className="flex flex-wrap gap-1.5">
                {task.files.map((f) => (
                  <code key={f} className="rounded bg-raised px-1.5 py-0.5 text-[0.7rem]">
                    {f}
                  </code>
                ))}
              </div>
            </section>
          )}

          {task.deps.length > 0 && (
            <section>
              <p className="eyebrow mb-1.5">Bergantung pada</p>
              <p className="font-mono text-xs">{task.deps.join(', ')}</p>
            </section>
          )}

          {task.note && (
            <section>
              <p className="eyebrow mb-1.5">Catatan</p>
              <p className="text-xs leading-relaxed text-muted">{task.note}</p>
            </section>
          )}

          <p className="border-t border-line pt-3 text-[0.68rem] text-faint">
            Diperbarui {relativeTime(task.updatedAt)}
          </p>
        </div>
      )}
    </Modal>
  );
}
