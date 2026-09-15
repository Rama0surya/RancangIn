import { useEffect, useMemo } from 'react';
import { ReactFlow, Background, Controls, MiniMap, Handle, Position, useNodesState, useEdgesState } from '@xyflow/react';
import { GitBranch, Zap } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import { EmptyState, StatusDot, cx } from './ui.jsx';

/**
 * Peta URUTAN pengerjaan.
 *
 * Bedanya dengan tab Struktur, dan ini inti seluruh berkas: di sini sumbu X adalah
 * GELOMBANG, dan garis di antara kartu adalah DEPENDENSI sungguhan — bukan garis
 * kepemilikan.
 *
 * Struktur menjawab "kemampuan ini terdiri dari apa saja". Peta ini menjawab
 * pertanyaan yang sebenarnya dicari orang saat membuka roadmap: mana yang boleh
 * dikerjakan sekarang, mana yang menunggu apa, dan rantai mana yang menentukan
 * panjang proyek. Prioritas MUST/SHOULD/LATER tidak pernah bisa menjawabnya —
 * dua fitur MUST bisa saja yang satu sepenuhnya tertahan oleh yang lain.
 *
 * Seluruh angkanya datang dari server (pipeline/roadmap.js), tidak dihitung ulang
 * di sini. Itu yang membuat gambar ini, `rancang next`, dan docs/09-roadmap.md
 * mustahil menyebut urutan yang berbeda.
 */

const FASE = { MUST: 1, SHOULD: 2, LATER: 3 };

const COL_W = 260;
const ROW_H = 58;
const LANE_PAD = 34; // ruang untuk judul jalur
const LANE_GAP = 26;
const CARD_W = 210;

/* ---------------------------------------------------------------- simpul */

function TaskNode({ data }) {
  return (
    <div
      className={cx(
        'rounded-lg border bg-surface px-2.5 py-2 shadow-sm transition-colors',
        data.terpilih ? 'border-accent ring-1 ring-accent/40' : data.kritis ? 'border-accent/60' : 'border-line',
        data.siap && 'ring-1 ring-ok/40'
      )}
      style={{ width: CARD_W }}
    >
      <Handle type="target" position={Position.Left} />

      <div className="flex items-center gap-1.5">
        <StatusDot status={data.status} size={5} />
        <span className="font-mono text-[0.6rem] font-semibold text-accent">{data.code}</span>
        {data.siap && (
          <span className="ml-auto flex items-center gap-0.5 font-mono text-[0.55rem] font-semibold uppercase text-ok">
            <Zap size={8} />
            siap
          </span>
        )}
        {!data.siap && data.bobot > 0 && (
          <span className="ml-auto font-mono text-[0.55rem] text-faint" title={`Membuka ${data.bobot} task lain`}>
            +{data.bobot}
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={data.onSelect}
        disabled={!data.onSelect}
        title={data.label}
        // min-h-7 = 28px, ambang sasaran sentuh yang dijaga scripts/ui-check.mjs.
        // Kartu ini padat karena grafiknya bisa memuat puluhan task, tapi padat
        // tidak boleh berarti tidak bisa ditekan di layar sentuh.
        className={cx(
          'mt-1 line-clamp-2 flex min-h-7 w-full items-center text-left text-[0.7rem] leading-snug enabled:hover:text-accent',
          data.status === 'done' && 'text-muted line-through'
        )}
      >
        {data.label}
      </button>

      {data.menunggu?.length > 0 && (
        <p
          className="mt-1 truncate font-mono text-[0.55rem] text-faint"
          title={`Menunggu ${data.menunggu.join(', ')}`}
        >
          ⟵ {data.menunggu.join(' ')}
        </p>
      )}

      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** Label jalur fitur di tepi kiri. Bukan kartu — ia penanda baris, bukan objek. */
function LaneNode({ data }) {
  return (
    <div className="pointer-events-none select-none">
      <p className="eyebrow flex items-center gap-1.5 whitespace-nowrap text-accent">
        {data.label}
        {data.fase && <span className="text-faint">· fase {data.fase}</span>}
      </p>
      {data.tonggak && <p className="mt-0.5 whitespace-nowrap text-[0.6rem] text-faint">{data.tonggak}</p>}
    </div>
  );
}

/** Kepala kolom: nomor gelombang dan berapa task di dalamnya. */
function WaveNode({ data }) {
  return (
    <div className="pointer-events-none select-none">
      <p className={cx('eyebrow whitespace-nowrap', data.pertama ? 'text-ok' : 'text-muted')}>
        {data.pertama ? 'Siap sekarang' : `Gelombang ${data.no}`}
      </p>
      <p className="mt-0.5 whitespace-nowrap text-[0.6rem] text-faint">{data.jumlah} task</p>
    </div>
  );
}

const nodeTypes = { task: TaskNode, lane: LaneNode, wave: WaveNode };

/* ------------------------------------------------------------ tata letak */

function buildGraph({ features, tasks, roadmap, terpilih, onSelect }) {
  const nodes = [];
  const edges = [];

  const level = roadmap?.level || {};
  const bobot = roadmap?.bobot || {};
  const siap = new Set(roadmap?.siap || []);
  const kritis = new Set(roadmap?.jalurKritis || []);
  const tonggak = new Map((roadmap?.tonggak || []).map((m) => [m.featureId, m]));

  const byCode = new Map(tasks.map((t) => [t.code, t]));
  const status = new Map(tasks.map((t) => [t.code, t.status]));
  const gelombangMaks = Math.max(0, ...Object.values(level));

  // Jalur: satu per fitur, diurutkan sesuai urutan pengerjaan yang sebenarnya —
  // fitur yang bisa dimulai lebih dulu ditaruh di atas. Ini sengaja BUKAN urutan
  // prioritas: prioritas sudah terbukti bukan urutan.
  const urutFitur = [...features].sort((a, b) => {
    const ma = tonggak.get(a.id)?.mulai ?? 99;
    const mb = tonggak.get(b.id)?.mulai ?? 99;
    return ma - mb || (FASE[a.priority] || 9) - (FASE[b.priority] || 9) || a.position - b.position;
  });

  const jalur = [
    ...urutFitur.map((f) => ({ id: f.id, title: f.title, fase: FASE[f.priority], milik: tasks.filter((t) => t.featureId === f.id) })),
    { id: null, title: 'Pekerjaan lintas fitur', fase: null, milik: tasks.filter((t) => !t.featureId) }
  ].filter((l) => l.milik.length);

  let y = 40; // ruang untuk kepala kolom

  for (const l of jalur) {
    const perGelombang = new Map();
    for (const t of l.milik) {
      const g = level[t.code] ?? 0;
      if (!perGelombang.has(g)) perGelombang.set(g, []);
      perGelombang.get(g).push(t);
    }
    const tinggi = Math.max(...[...perGelombang.values()].map((v) => v.length), 1);

    const m = tonggak.get(l.id);
    nodes.push({
      id: `lane-${l.id || 'lepas'}`,
      type: 'lane',
      position: { x: -190, y: y + 4 },
      draggable: false,
      selectable: false,
      data: {
        label: l.title,
        fase: l.fase,
        tonggak: m?.total
          ? `${m.done}/${m.total} · utuh setelah gelombang ${m.selesai}` +
            (m.tertahanOleh?.length ? ` · menunggu ${m.tertahanOleh.join(', ')}` : '')
          : null
      }
    });

    for (const [g, daftar] of perGelombang) {
      for (const [i, t] of daftar.entries()) {
        nodes.push({
          id: t.code,
          type: 'task',
          position: { x: g * COL_W, y: y + LANE_PAD + i * ROW_H },
          data: {
            code: t.code,
            label: t.title,
            status: t.status,
            siap: siap.has(t.code),
            kritis: kritis.has(t.code),
            bobot: bobot[t.code] || 0,
            menunggu: t.status === 'todo' ? (t.deps || []).filter((d) => status.get(d) !== 'done') : [],
            terpilih: terpilih?.kind === 'task' && terpilih.id === t.id,
            onSelect: onSelect ? () => onSelect({ kind: 'task', id: t.id }) : undefined
          }
        });
      }
    }

    y += LANE_PAD + tinggi * ROW_H + LANE_GAP;
  }

  // Kepala kolom per gelombang.
  for (let g = 0; g <= gelombangMaks; g++) {
    const jumlah = tasks.filter((t) => (level[t.code] ?? 0) === g).length;
    if (!jumlah) continue;
    nodes.push({
      id: `wave-${g}`,
      type: 'wave',
      position: { x: g * COL_W, y: 0 },
      draggable: false,
      selectable: false,
      data: { no: g + 1, jumlah, pertama: g === 0 }
    });
  }

  // Sisi = dependensi sungguhan. Yang melompati batas fitur diberi warna aksen:
  // sisi itulah yang menentukan urutan antar fitur, dan justru sisi itu yang tidak
  // pernah punya garis sama sekali di peta kepemilikan.
  for (const t of tasks) {
    for (const d of t.deps || []) {
      const dari = byCode.get(d);
      if (!dari) continue;
      const lintas = (dari.featureId || null) !== (t.featureId || null);
      const diJalurKritis = kritis.has(d) && kritis.has(t.code);
      edges.push({
        id: `${d}->${t.code}`,
        source: d,
        target: t.code,
        animated: diJalurKritis,
        style: {
          stroke: diJalurKritis ? 'var(--accent)' : lintas ? 'var(--warn)' : 'var(--line-strong)',
          strokeWidth: diJalurKritis ? 2 : 1
        }
      });
    }
  }

  return { nodes, edges, tinggi: y, lebar: (gelombangMaks + 1) * COL_W };
}

/* -------------------------------------------------------------- komponen */

export default function ExecutionFlow({ features, tasks, roadmap, terpilih, panel, onSelect }) {
  const graph = useMemo(
    () => buildGraph({ features, tasks, roadmap, terpilih, onSelect }),
    [features, tasks, roadmap, terpilih, onSelect]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(graph.edges);

  useEffect(() => {
    setNodes((prev) => {
      const moved = new Map(prev.map((n) => [n.id, n.position]));
      return graph.nodes.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id) } : n));
    });
    setEdges(graph.edges);
  }, [graph, setNodes, setEdges]);

  if (!tasks.length) {
    return (
      <EmptyState
        icon={GitBranch}
        title="Urutan belum bisa dihitung"
        body="Urutan pengerjaan diturunkan dari dependensi antar task. Urai task lebih dulu di tab Fitur & Task."
      />
    );
  }

  const adaDependensi = tasks.some((t) => (t.deps || []).length);

  return (
    <div className="relative h-[calc(100vh-20rem)] min-h-100 overflow-hidden rounded-xl border border-line">
      {/* Graf tanpa satu pun dependensi bukan graf; ia daftar. Mengatakannya terus
          terang lebih berguna daripada menggambar kolom tunggal dan membiarkan
          orang menyimpulkan sendiri bahwa petanya rusak. */}
      {!adaDependensi && (
        <div className="absolute left-3 right-3 top-3 z-10 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-[0.7rem] text-warn">
          Tidak ada satu pun dependensi antar task, jadi semuanya jatuh di gelombang pertama.
          Urutan pengerjaan belum bisa dihitung — isi kolom <span className="font-mono">Bergantung pada</span> di
          panel task, atau jalankan ulang tahap Task.
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        fitView={graph.tinggi < 1400}
        fitViewOptions={{ padding: 0.1, minZoom: 0.35, maxZoom: 1 }}
        defaultViewport={{ x: 210, y: 24, zoom: 0.8 }}
        minZoom={0.15}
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
          nodeColor={(n) => (n.type === 'task' ? 'var(--muted)' : 'transparent')}
          maskColor="color-mix(in srgb, var(--bg) 70%, transparent)"
        />
      </ReactFlow>

      {panel}
    </div>
  );
}
