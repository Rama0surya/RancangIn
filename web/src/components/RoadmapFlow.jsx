import { useEffect, useMemo } from 'react';
import { ReactFlow, Background, Controls, MiniMap, Handle, Position, useNodesState, useEdgesState } from '@xyflow/react';
import { ChevronRight, FileText, GitBranch, LayoutGrid, ListChecks, Wrench } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import { EmptyState, StatusDot, cx } from './ui.jsx';

const STATUS_TINT = {
  todo: 'var(--faint)',
  doing: 'var(--info)',
  done: 'var(--ok)',
  failed: 'var(--bad)'
};

// Prioritas di PRD diterjemahkan jadi fase pengerjaan: yang MUST dikerjakan lebih
// dulu, SHOULD menyusul, LATER paling belakang.
const PHASE = { MUST: 1, SHOULD: 2, LATER: 3 };

const PREVIEW = 3; // butir yang ditampilkan sebelum "Lihat semua"

/* ---------------------------------------------------------------- simpul */

function RootNode({ data }) {
  return (
    <div className="w-56 rounded-xl border border-line bg-surface px-4 py-3 shadow-sm">
      <div className="flex items-center gap-2">
        <FileText size={14} className="text-accent" />
        <p className="text-sm font-semibold leading-tight">{data.label}</p>
      </div>
      <p className="mt-1.5 text-[0.68rem] text-muted">{data.status}</p>
      <p className="mt-2 flex gap-2 text-[0.65rem] text-faint">
        <span>{data.featureCount} fitur</span>
        <span>·</span>
        <span>{data.taskCount} task</span>
      </p>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function FeatureNode({ data }) {
  const pct = data.total ? Math.round((data.done / data.total) * 100) : 0;

  return (
    <div className="relative w-60 rounded-xl border border-line bg-surface px-3.5 py-3 shadow-sm">
      <Handle type="target" position={Position.Left} />

      {/* Penanda fase diletakkan menonjol di sudut, seperti pada rujukan. */}
      <span className="absolute -top-2 right-3 rounded-md border border-accent/45 bg-surface px-1.5 py-0.5 font-mono text-[0.56rem] font-bold uppercase tracking-widest text-accent">
        Fase {data.phase}
      </span>

      <div className="flex items-start gap-2">
        <LayoutGrid size={14} className="mt-0.5 shrink-0 text-accent" />
        <p className="text-[0.82rem] font-semibold leading-snug">{data.label}</p>
      </div>

      <p className="mt-1.5 flex items-center gap-1.5 text-[0.68rem] text-muted">
        <StatusDot status={data.total && data.done === data.total ? 'done' : data.doing ? 'doing' : 'todo'} size={6} />
        {data.total === 0 ? 'Belum ada task' : data.done === data.total ? 'Selesai' : data.doing ? 'Dikerjakan' : 'Direncanakan'}
        {data.total > 0 && (
          <span className="ml-auto font-mono tabular-nums text-faint">
            {data.done}/{data.total}
          </span>
        )}
      </p>

      {data.total > 0 && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-raised">
          <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${pct}%` }} />
        </div>
      )}

      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/**
 * Satu kartu berisi seluruh anak sebuah fitur.
 *
 * Ini pilihan tata letak yang penting: menggambar tiap task sebagai simpul sendiri
 * membuat grafik dengan 40 task jadi rimbun dan tidak terbaca. Mengelompokkannya
 * ke dalam satu kartu menjaga jumlah simpul tetap sebanding dengan jumlah fitur.
 */
function GroupNode({ data }) {
  const Icon = data.kind === 'sub' ? ListChecks : Wrench;

  return (
    <div className="w-64 rounded-xl border border-line bg-surface p-2.5 shadow-sm">
      <Handle type="target" position={Position.Left} />

      <p className="eyebrow mb-2 flex items-center gap-1.5 px-1">
        <Icon size={11} />
        {data.kind === 'sub' ? 'Sub fitur' : 'Task'}
      </p>

      <ul className="space-y-1">
        {data.items.slice(0, PREVIEW).map((it) => (
          <li
            key={it.key}
            className="flex items-center gap-2 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[0.72rem] leading-snug"
          >
            {/* Sub-fitur sengaja tidak membawa status — ia label pengelompok, bukan
                unit kerja. Titiknya hanya muncul untuk task, yang statusnya nyata. */}
            {it.status && <StatusDot status={it.status} size={5} />}
            {it.code && <span className="font-mono text-[0.62rem] font-semibold text-accent">{it.code}</span>}
            <span className={cx('truncate', it.status === 'done' && 'text-muted line-through')}>{it.label}</span>
            {/* Terblokir bukan sekadar "belum dikerjakan" — ia belum BOLEH dikerjakan. */}
            {it.blocked?.length > 0 && (
              <span className="ml-auto shrink-0 font-mono text-[0.58rem] text-faint" title={`Menunggu ${it.blocked.join(', ')}`}>
                ⟵ {it.blocked.join(', ')}
              </span>
            )}
          </li>
        ))}
      </ul>

      {data.items.length > PREVIEW && (
        <button
          type="button"
          onClick={data.onOpen}
          className="mt-1.5 flex w-full items-center justify-end gap-0.5 px-1 py-1 text-[0.68rem] text-muted transition-colors hover:text-accent"
        >
          Lihat semua ({data.items.length})
          <ChevronRight size={11} />
        </button>
      )}

      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { root: RootNode, feature: FeatureNode, group: GroupNode };

/* ------------------------------------------------------------ tata letak */

const COL_ROOT = 0;
const COL_FEATURE = 300;
const COL_GROUP = 620;
const ROW_GAP = 22;
const CARD_BASE = 46; // header kartu
const ITEM_H = 30;
const MORE_H = 26;
const FEATURE_H = 104;

function groupHeight(count) {
  return CARD_BASE + Math.min(count, PREVIEW) * ITEM_H + (count > PREVIEW ? MORE_H : 0);
}

function buildGraph({ plan, features, subfeatures, tasks, onOpenFeature, onOpenTasks }) {
  // Task yang belum bisa dikerjakan karena dependensinya belum selesai. Roadmap
  // mengurutkan fitur berdasarkan prioritas MUST/SHOULD/LATER, dan itu tidak menjawab
  // pertanyaan yang paling berguna sehari-hari: mana yang sudah boleh dikerjakan
  // sekarang. Dependensi yang menjawabnya, dan ini pasangan visual `rancang next`.
  const statusByCode = new Map((tasks || []).map((t) => [t.code, t.status]));
  const blockedBy = (t) =>
    t.status === 'todo' ? (t.deps || []).filter((d) => statusByCode.get(d) !== 'done') : [];

  const nodes = [];
  const edges = [];

  const tasksByFeature = new Map(features.map((f) => [f.id, []]));
  const orphanTasks = [];
  for (const t of tasks) {
    if (t.featureId && tasksByFeature.has(t.featureId)) tasksByFeature.get(t.featureId).push(t);
    else orphanTasks.push(t);
  }

  const subsByFeature = new Map(features.map((f) => [f.id, []]));
  for (const s of subfeatures || []) {
    if (subsByFeature.has(s.feature_id)) subsByFeature.get(s.feature_id).push(s);
  }

  // Fitur diurutkan per fase supaya membaca grafik dari atas ke bawah sama dengan
  // urutan pengerjaan.
  const ordered = [...features].sort(
    (a, b) => (PHASE[a.priority] || 9) - (PHASE[b.priority] || 9) || a.position - b.position
  );

  let y = 0;

  for (const f of ordered) {
    const featureTasks = tasksByFeature.get(f.id) || [];
    const subs = subsByFeature.get(f.id) || [];

    // TASK yang menentukan progress, selalu. Versi sebelumnya mendahulukan sub-fitur
    // begitu ada — dan sub-fitur tidak punya status yang hidup: ia ditulis sekali saat
    // dibuat dengan nilai 'draft' dan tidak pernah diubah apa pun, sementara di sini
    // dibaca sebagai `=== 'accepted' ? done : todo`. Akibatnya terukur: fitur dengan
    // 11 dari 11 task selesai tetap menampilkan daftar serba "todo", bertentangan
    // dengan badge di node induknya sendiri yang menghitung task.
    //
    // Sub-fitur tetap boleh tampil, tapi sebagai label pengelompok tanpa status —
    // hanya ketika memang belum ada task sama sekali untuk fitur itu.
    const items = featureTasks.length
      ? featureTasks.map((t) => ({
          key: t.id,
          code: t.code,
          label: t.title,
          status: t.status,
          blocked: blockedBy(t)
        }))
      : subs.map((s) => ({ key: s.id, label: s.title }));

    const rowH = Math.max(FEATURE_H, items.length ? groupHeight(items.length) : 0);

    nodes.push({
      id: `f-${f.id}`,
      type: 'feature',
      position: { x: COL_FEATURE, y: y + (rowH - FEATURE_H) / 2 },
      data: {
        label: f.title,
        phase: PHASE[f.priority] || 3,
        done: featureTasks.filter((t) => t.status === 'done').length,
        doing: featureTasks.some((t) => t.status === 'doing'),
        total: featureTasks.length
      }
    });
    edges.push({ id: `e-root-${f.id}`, source: 'root', target: `f-${f.id}` });

    if (items.length) {
      const h = groupHeight(items.length);
      nodes.push({
        id: `g-${f.id}`,
        type: 'group',
        position: { x: COL_GROUP, y: y + (rowH - h) / 2 },
        data: { kind: featureTasks.length ? 'task' : 'sub', items, onOpen: () => onOpenFeature(f) }
      });
      edges.push({
        id: `e-${f.id}-g`,
        source: `f-${f.id}`,
        target: `g-${f.id}`,
        animated: featureTasks.some((t) => t.status === 'doing')
      });
    }

    y += rowH + ROW_GAP;
  }

  // Task yang tidak dimiliki fitur mana pun (setup proyek, CI, dokumentasi) diberi
  // barisnya sendiri, bukan ditempelkan ke fitur acak.
  if (orphanTasks.length) {
    const items = orphanTasks.map((t) => ({ key: t.id, code: t.code, label: t.title, status: t.status }));
    const h = groupHeight(items.length);
    const rowH = Math.max(FEATURE_H, h);

    nodes.push({
      id: 'f-orphan',
      type: 'feature',
      position: { x: COL_FEATURE, y: y + (rowH - FEATURE_H) / 2 },
      data: {
        label: 'Pekerjaan lintas fitur',
        phase: 1,
        done: orphanTasks.filter((t) => t.status === 'done').length,
        doing: orphanTasks.some((t) => t.status === 'doing'),
        total: orphanTasks.length
      }
    });
    edges.push({ id: 'e-root-orphan', source: 'root', target: 'f-orphan' });

    nodes.push({
      id: 'g-orphan',
      type: 'group',
      position: { x: COL_GROUP, y: y + (rowH - h) / 2 },
      data: { kind: 'task', items, onOpen: onOpenTasks }
    });
    edges.push({
      id: 'e-orphan-g',
      source: 'f-orphan',
      target: 'g-orphan',
      animated: orphanTasks.some((t) => t.status === 'doing')
    });

    y += rowH + ROW_GAP;
  }

  nodes.unshift({
    id: 'root',
    type: 'root',
    position: { x: COL_ROOT, y: Math.max(0, y / 2 - 50) },
    data: {
      label: plan.name,
      status: plan.counts?.total ? 'Dalam pengerjaan' : 'Perencanaan',
      featureCount: features.length,
      taskCount: tasks.length
    }
  });

  return { nodes, edges };
}

/* -------------------------------------------------------------- komponen */

export default function RoadmapFlow({ plan, features, subfeatures, tasks, onOpenFeature, onOpenTasks }) {
  const graph = useMemo(
    () => buildGraph({ plan, features, subfeatures, tasks, onOpenFeature, onOpenTasks }),
    [plan, features, subfeatures, tasks, onOpenFeature, onOpenTasks]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(graph.edges);

  // Data bisa berubah dari SSE (mis. CLI menandai task selesai); grafik disusun
  // ulang, tapi posisi hasil geseran pengguna dipertahankan.
  useEffect(() => {
    setNodes((prev) => {
      const moved = new Map(prev.map((n) => [n.id, n.position]));
      return graph.nodes.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id) } : n));
    });
    setEdges(graph.edges);
  }, [graph, setNodes, setEdges]);

  if (!features.length && !tasks.length) {
    return (
      <EmptyState
        icon={GitBranch}
        title="Roadmap belum bisa digambar"
        body="Roadmap disusun dari fitur dan task. Urai keduanya lebih dulu di tab Fitur & Task."
      />
    );
  }

  return (
    <div className="h-[calc(100vh-14rem)] min-h-100 overflow-hidden rounded-xl border border-line">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.12, minZoom: 0.4, maxZoom: 1 }}
        minZoom={0.2}
        maxZoom={1.5}
        defaultEdgeOptions={{ type: 'bezier' }}
        proOptions={{ hideAttribution: true }}
        nodesConnectable={false}
        edgesFocusable={false}
      >
        <Background color="var(--line)" gap={18} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => (n.type === 'root' ? 'var(--accent)' : n.type === 'feature' ? 'var(--muted)' : 'var(--line)')}
          maskColor="color-mix(in srgb, var(--bg) 70%, transparent)"
        />
      </ReactFlow>
    </div>
  );
}
