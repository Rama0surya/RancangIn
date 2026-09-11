import { useEffect, useMemo } from 'react';
import { ReactFlow, Background, Controls, MiniMap, Handle, Position, useNodesState, useEdgesState } from '@xyflow/react';
import { ChevronRight, FileText, GitBranch, LayoutGrid, ListChecks, Plus, Wrench } from 'lucide-react';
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
    <div
      className={cx(
        'relative w-60 rounded-xl border bg-surface px-3.5 py-3 shadow-sm transition-colors',
        data.terpilih ? 'border-accent ring-1 ring-accent/40' : 'border-line'
      )}
    >
      <Handle type="target" position={Position.Left} />

      {/* Penanda fase diletakkan menonjol di sudut, seperti pada rujukan. */}
      <span className="absolute -top-2 right-3 rounded-md border border-accent/45 bg-surface px-1.5 py-0.5 font-mono text-[0.56rem] font-bold uppercase tracking-widest text-accent">
        Fase {data.phase}
      </span>

      <div className="flex items-start gap-2">
        <LayoutGrid size={14} className="mt-0.5 shrink-0 text-accent" />
        {/* Judul adalah pintu masuk ke panel sunting. Seluruh isi fitur — ringkasan
            panjang, prioritas — tidak akan pernah muat di kartu selebar ini. */}
        <button
          type="button"
          onClick={data.onSelect}
          disabled={!data.onSelect}
          title={data.onSelect ? 'Buka dan sunting fitur ini' : undefined}
          className="min-w-0 flex-1 text-left text-[0.82rem] font-semibold leading-snug enabled:hover:text-accent"
        >
          {data.label}
        </button>
        {data.onAddSub && (
          <button
            type="button"
            onClick={data.onAddSub}
            title="Tambah sub-fitur"
            className="shrink-0 rounded border border-line px-1 py-0.5 text-faint transition-colors hover:border-accent hover:text-accent"
          >
            <Plus size={11} />
          </button>
        )}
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
            <button
              type="button"
              onClick={() => data.onSelectTask?.(it.key)}
              disabled={!data.onSelectTask || !it.status}
              className={cx(
                'min-w-0 truncate text-left enabled:hover:text-accent',
                it.status === 'done' && 'text-muted line-through'
              )}
              title={data.onSelectTask && it.status ? `Buka dan sunting: ${it.label}` : it.label}
            >
              {it.label}
            </button>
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

/**
 * Satu sub-fitur beserta task yang mewujudkannya.
 *
 * Statusnya DITURUNKAN dari task, tidak dibaca dari kolom status sub-fitur.
 * Kolom itu ditulis sekali bernilai 'draft' saat dibuat dan tidak pernah diubah
 * apa pun — membacanya pernah membuat fitur dengan 11 dari 11 task selesai
 * tampil serba "todo", bertentangan dengan badge di node induknya sendiri.
 */
function SubNode({ data }) {
  const selesai = data.items.filter((t) => t.status === 'done').length;
  const total = data.items.length;
  const status = !total ? 'todo' : selesai === total ? 'done' : data.items.some((t) => t.status === 'doing') ? 'doing' : 'todo';

  return (
    <div
      className={cx(
        'w-96 rounded-xl border bg-surface p-2.5 shadow-sm transition-colors',
        data.terpilih ? 'border-accent ring-1 ring-accent/40' : 'border-line'
      )}
    >
      <Handle type="target" position={Position.Left} />

      <div className="mb-2 flex items-start gap-1.5 px-1">
        {data.unmapped ? (
          <span className="eyebrow flex items-center gap-1.5 text-warn">
            <Wrench size={11} />
            Belum dipetakan
          </span>
        ) : (
          <>
            <StatusDot status={status} size={6} className="mt-1" />
            <button
              type="button"
              onClick={data.onSelect}
              title="Buka dan sunting sub-fitur ini"
              className="min-w-0 flex-1 text-left text-[0.74rem] font-medium leading-snug hover:text-accent"
            >
              {data.title}
            </button>
            <span className="shrink-0 font-mono text-[0.6rem] tabular-nums text-faint">
              {selesai}/{total}
            </span>
          </>
        )}
        {data.onAddTask && (
          <button
            type="button"
            onClick={data.onAddTask}
            title="Tambah task ke sub-fitur ini"
            className="shrink-0 rounded border border-line px-1 py-0.5 text-faint transition-colors hover:border-accent hover:text-accent"
          >
            <Plus size={10} />
          </button>
        )}
      </div>

      {/* Ringkasan dari model adalah satu-satunya kalimat yang menjelaskan MENGAPA
          sub-fitur ini ada. Tanpanya peta cuma daftar judul pendek, dan justru
          kalimat inilah yang membuat pengguna sadar hasil pecahannya meleset. */}
      {data.summary && !data.unmapped && (
        <p className="mb-2 px-1 text-[0.64rem] leading-snug text-faint line-clamp-2" title={data.summary}>
          {data.summary}
        </p>
      )}

      {total ? (
        <ul className="space-y-1">
          {data.items.map((it) => (
            <li
              key={it.key}
              className="flex items-center gap-2 rounded-lg border border-line bg-raised px-2 py-1.5 text-[0.7rem] leading-snug"
            >
              <StatusDot status={it.status} size={5} />
              <span className="font-mono text-[0.6rem] font-semibold text-accent">{it.code}</span>
              <button
                type="button"
                onClick={() => data.onSelectTask?.(it.key)}
                disabled={!data.onSelectTask}
                className={cx(
                  'min-w-0 flex-1 truncate text-left enabled:hover:text-accent',
                  it.status === 'done' && 'text-muted line-through'
                )}
                title={data.onSelectTask ? `Buka dan sunting: ${it.label}` : it.label}
              >
                {it.label}
              </button>
              {/* Terblokir bukan sekadar "belum dikerjakan" — ia belum BOLEH dikerjakan. */}
              {it.blocked?.length > 0 && (
                <span
                  className="shrink-0 font-mono text-[0.56rem] text-faint"
                  title={`Menunggu ${it.blocked.join(', ')}`}
                >
                  ⟵ {it.blocked.join(' ')}
                </span>
              )}
              {/* Memindahkan task antar sub-fitur inilah yang membuat peta ini
                  bisa dibentuk, bukan cuma dibaca. Pilihannya dibatasi ke
                  sub-fitur milik fitur yang sama — task di sub-fitur fitur lain
                  menghasilkan peta yang berbohong.

                  Pilihan yang sedang aktif diberi label pendek "di sini", bukan
                  judul sub-fiturnya sendiri: select menampilkan teks pilihan
                  terpilih, dan judul sepanjang 60 karakter membuat kotaknya
                  melebar sampai judul task-nya sendiri terdesak jadi nol lebar —
                  terlihat langsung di tangkapan layar sebelumnya. */}
              {data.pindah?.length > 0 && (
                <select
                  className="w-16 shrink-0 rounded border border-line bg-surface px-1 py-0.5 text-[0.58rem] text-muted"
                  value={data.unmapped ? '' : data.subId}
                  onChange={(e) => data.onMove?.(it.key, e.target.value || null)}
                  title="Pindahkan task ini ke sub-fitur lain"
                >
                  <option value="">{data.unmapped ? 'di sini' : 'lepaskan'}</option>
                  {data.pindah.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.id === data.subId ? 'di sini' : o.title.slice(0, 60)}
                    </option>
                  ))}
                </select>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-1 py-2 text-[0.68rem] text-faint">Belum ada task yang dikaitkan ke sini.</p>
      )}

      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { root: RootNode, feature: FeatureNode, group: GroupNode, sub: SubNode };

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

/**
 * Tinggi satu kartu sub-fitur.
 *
 * Sengaja BUKAN `groupHeight`. Kartu sub-fitur menggambar seluruh task-nya, bukan
 * tiga teratas, jadi rumus yang berhenti menghitung di butir ketiga meremehkan
 * tingginya — dan sub-fitur dengan enam task menimpa kartu di bawahnya. Itu
 * terlihat langsung di tangkapan layar pertama tata letak ini.
 */
// Angka-angka ini dikalibrasi dari tinggi yang benar-benar terender di peramban
// (26 kartu diukur lewat getBoundingClientRect), bukan ditaksir: 37 karakter per
// baris judul, 16px per baris, 44px per baris task berikut jaraknya. Semuanya
// dibulatkan ke atas — kelebihan ruang cuma terlihat renggang, kekurangan ruang
// membuat kartu saling menimpa.
const SUB_PAD = 30; // padding kartu + jarak bawah judul
const SUB_TITLE_LINE = 16;
const SUB_TITLE_CHARS = 54; // karakter per baris judul pada lebar w-96
const SUB_SUMMARY_H = 38; // ringkasan dipangkas dua baris
const SUB_ITEM_H = 44;
const SUB_EMPTY_H = 32;
const SUB_GAP = 14;

function subHeight(sub, count) {
  const judul = sub?.title || 'Belum dipetakan';
  const baris = Math.max(1, Math.ceil(judul.length / SUB_TITLE_CHARS));
  return (
    SUB_PAD +
    baris * SUB_TITLE_LINE +
    (sub?.summary ? SUB_SUMMARY_H : 0) +
    (count ? count * SUB_ITEM_H : SUB_EMPTY_H)
  );
}

function buildGraph({
  plan,
  features,
  subfeatures,
  tasks,
  terpilih,
  onOpenFeature,
  onOpenTasks,
  onMoveTask,
  onAddSub,
  onAddTask,
  onSelect
}) {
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
    // Sub-fitur digambar sebagai BARIS TERSENDIRI berisi task masing-masing,
    // bukan disembunyikan begitu ada task. Versi sebelumnya menyembunyikannya —
    // dan karena hampir setiap fitur punya task, lapisan sub-fitur praktis tidak
    // pernah terlihat sama sekali.
    const pakaiSub = subs.length > 0;

    const perSub = new Map(subs.map((sf) => [sf.id, []]));
    const belumDipetakan = [];
    for (const t of featureTasks) {
      if (t.subfeatureId && perSub.has(t.subfeatureId)) perSub.get(t.subfeatureId).push(t);
      else belumDipetakan.push(t);
    }

    const asItem = (t) => ({
      key: t.id,
      code: t.code,
      label: t.title,
      status: t.status,
      blocked: blockedBy(t)
    });

    const items = featureTasks.length ? featureTasks.map(asItem) : subs.map((sf) => ({ key: sf.id, label: sf.title }));

    // Tinggi baris fitur = tumpukan seluruh node sub-fitur di sebelahnya.
    const barisSub = pakaiSub
      ? [
          ...subs.map((sf) => ({ sf, daftar: perSub.get(sf.id) || [] })),
          ...(belumDipetakan.length ? [{ sf: null, daftar: belumDipetakan }] : [])
        ]
      : [];
    const tinggiSub = barisSub.map(({ sf, daftar }) => subHeight(sf, daftar.length));
    const tinggiTumpukan = tinggiSub.reduce((a, b) => a + b + SUB_GAP, 0) - (tinggiSub.length ? SUB_GAP : 0);

    const rowH = pakaiSub
      ? Math.max(FEATURE_H, tinggiTumpukan)
      : Math.max(FEATURE_H, items.length ? groupHeight(items.length) : 0);

    nodes.push({
      id: `f-${f.id}`,
      type: 'feature',
      position: { x: COL_FEATURE, y: y + (rowH - FEATURE_H) / 2 },
      data: {
        label: f.title,
        phase: PHASE[f.priority] || 3,
        done: featureTasks.filter((t) => t.status === 'done').length,
        doing: featureTasks.some((t) => t.status === 'doing'),
        total: featureTasks.length,
        terpilih: terpilih?.kind === 'feature' && terpilih.id === f.id,
        onAddSub: onAddSub ? () => onAddSub(f) : undefined,
        onSelect: onSelect ? () => onSelect({ kind: 'feature', id: f.id }) : undefined
      }
    });
    edges.push({ id: `e-root-${f.id}`, source: 'root', target: `f-${f.id}` });

    if (pakaiSub) {
      const pindah = subs.map((sf) => ({ id: sf.id, title: sf.title }));
      let sy = y + (rowH - tinggiTumpukan) / 2;

      for (const [i, { sf, daftar }] of barisSub.entries()) {
        const id = sf ? `s-${sf.id}` : `s-lepas-${f.id}`;

        nodes.push({
          id,
          type: 'sub',
          position: { x: COL_GROUP, y: sy },
          data: {
            title: sf?.title || '',
            summary: sf?.summary || '',
            subId: sf?.id || '',
            unmapped: !sf,
            items: daftar.map(asItem),
            pindah,
            terpilih: Boolean(sf) && terpilih?.kind === 'subfeature' && terpilih.id === sf.id,
            onSelect: sf && onSelect ? () => onSelect({ kind: 'subfeature', id: sf.id }) : undefined,
            onSelectTask: onSelect ? (taskId) => onSelect({ kind: 'task', id: taskId }) : undefined,
            onAddTask: onAddTask ? () => onAddTask(f, sf) : undefined,
            onMove: (taskId, subId) => onMoveTask?.(taskId, subId)
          }
        });
        edges.push({
          id: `e-${f.id}-${id}`,
          source: `f-${f.id}`,
          target: id,
          animated: daftar.some((t) => t.status === 'doing')
        });

        sy += tinggiSub[i] + SUB_GAP;
      }
    } else if (items.length) {
      const h = groupHeight(items.length);
      nodes.push({
        id: `g-${f.id}`,
        type: 'group',
        position: { x: COL_GROUP, y: y + (rowH - h) / 2 },
        data: {
          kind: featureTasks.length ? 'task' : 'sub',
          items,
          onOpen: () => onOpenFeature(f),
          onSelectTask: onSelect ? (taskId) => onSelect({ kind: 'task', id: taskId }) : undefined
        }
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
      data: {
        kind: 'task',
        items,
        onOpen: onOpenTasks,
        onSelectTask: onSelect ? (taskId) => onSelect({ kind: 'task', id: taskId }) : undefined
      }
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

  return { nodes, edges, tinggi: y };
}

/* -------------------------------------------------------------- komponen */

export default function RoadmapFlow({
  plan,
  features,
  subfeatures,
  tasks,
  terpilih,
  panel,
  onOpenFeature,
  onOpenTasks,
  onMoveTask,
  onAddSub,
  onAddTask,
  onSelect
}) {
  const graph = useMemo(
    () =>
      buildGraph({
        plan,
        features,
        subfeatures,
        tasks,
        terpilih,
        onOpenFeature,
        onOpenTasks,
        onMoveTask,
        onAddSub,
        onAddTask,
        onSelect
      }),
    [plan, features, subfeatures, tasks, terpilih, onOpenFeature, onOpenTasks, onMoveTask, onAddSub, onAddTask, onSelect]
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

  // Peta yang sudah dipecah jadi sub-fitur tumbuh ke BAWAH, bukan ke samping.
  // fitView pada grafik setinggi itu memaksa perbesaran ke batas bawah 0.4: judul
  // sub-fitur jadi tidak terbaca sementara separuh kanvas kosong melompong — persis
  // yang terjadi pada tangkapan layar pertama tata letak ini. Jadi peta tinggi
  // dibuka menempel di kiri-atas pada perbesaran yang terbaca; tombol "fit" bawaan
  // React Flow tetap ada untuk yang memang ingin melihat keseluruhannya sekaligus.
  const tinggi = graph.tinggi > 1400;

  if (!features.length && !tasks.length) {
    return (
      <EmptyState
        icon={GitBranch}
        title="Roadmap belum bisa digambar"
        body="Roadmap disusun dari fitur dan task. Urai keduanya lebih dulu di tab Fitur & Task."
      />
    );
  }

  // 20rem, bukan 14rem: kepala halaman sampai baris tombol roadmap terukur 305px,
  // sementara 14rem hanya menyisakan 224px — kanvasnya menjulur 81px di bawah tepi
  // layar. Itu tidak terasa selama isinya cuma gambar, tapi panel sunting punya
  // tombol Simpan di kakinya, dan tombol yang berada di luar layar sama saja
  // dengan tidak ada.
  return (
    <div className="relative h-[calc(100vh-20rem)] min-h-100 overflow-hidden rounded-xl border border-line">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        fitView={!tinggi}
        fitViewOptions={{ padding: 0.12, minZoom: 0.4, maxZoom: 1 }}
        defaultViewport={{ x: 24, y: 24, zoom: 0.85 }}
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

      {/* Panel sunting menumpang di atas kanvas, bukan di bawah halaman: peta ini
          sudah setinggi beberapa layar, dan panel yang berada di luarnya berarti
          menggulung menjauh dari node yang sedang disunting. */}
      {panel}
    </div>
  );
}
