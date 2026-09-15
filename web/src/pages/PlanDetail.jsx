import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Boxes,
  Download,
  FileText,
  GitBranch,
  Layers,
  Link2,
  ListChecks,
  Loader2,
  MessageSquare,
  Paperclip,
  Plus,
  Trash2
} from 'lucide-react';
import { get, post, patch, del, streamPost } from '../lib/api.js';
import { subscribe } from '../lib/api.js';
import { relativeTime } from '../lib/format.js';
import { TASK_STATUS_LABEL } from '../lib/doc.js';
import { Spinner, Tabs, Confirm, Modal, CopyButton, FullPageMessage, cx } from '../components/ui.jsx';
import StagesView from '../components/StagesView.jsx';
import DocsPane from '../components/DocsPane.jsx';
import FeaturesPane from '../components/FeaturesPane.jsx';
import KanbanBoard from '../components/KanbanBoard.jsx';
import RoadmapFlow from '../components/RoadmapFlow.jsx';
import ExecutionFlow from '../components/ExecutionFlow.jsx';
import NodeInspector from '../components/NodeInspector.jsx';
import FindingsBanner, { pesanPerbaikan } from '../components/FindingsBanner.jsx';
import ContextPane from '../components/ContextPane.jsx';
import ChatPane from '../components/ChatPane.jsx';

const VIEWS = [
  { id: 'tahap', label: 'Tahap', icon: Layers },
  { id: 'prd', label: 'PRD', icon: FileText },
  { id: 'task', label: 'Fitur & Task', icon: ListChecks },
  { id: 'roadmap', label: 'Roadmap', icon: GitBranch },
  { id: 'wiki', label: 'Dokumen', icon: Boxes },
  { id: 'konteks', label: 'Konteks', icon: Paperclip },
  { id: 'chat', label: 'Chat', icon: MessageSquare }
];

const RUTE_NODE = {
  feature: (id) => `/api/plan/features/${id}`,
  subfeature: (id) => `/api/plan/subfeatures/${id}`,
  task: (id) => `/api/plan/tasks/${id}`
};

export default function PlanDetail() {
  const { planId, view } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [searchParams, setSearchParams] = useSearchParams();
  const boardTab = searchParams.get('tab') === 'kanban' ? 'kanban' : 'fitur';
  const setBoardTab = (tab) => setSearchParams(tab === 'fitur' ? {} : { tab }, { replace: true });
  const [deleting, setDeleting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [generating, setGenerating] = useState('');
  const [atRisk, setAtRisk] = useState(null); // task berstatus yang akan hilang kalau diurai ulang

  const planQuery = useQuery({
    queryKey: ['plan', planId],
    queryFn: () => get(`/api/plans/${planId}`),
    // Selagi ada tahap berjalan, tanyakan berkala supaya penanda "sedang jalan" di
    // tab ikut padam begitu pekerjaannya selesai — termasuk ketika yang menonton
    // adalah tab lain yang tidak berlangganan aliran tahap itu.
    refetchInterval: (q) => (q.state.data?.running ? 10000 : false)
  });

  const boardQuery = useQuery({
    queryKey: ['board', planId],
    queryFn: async () => {
      const [f, t] = await Promise.all([
        get(`/api/plan/features/list?planId=${planId}`),
        get(`/api/plan/tasks/list?planId=${planId}`)
      ]);
      return {
        features: f.features,
        subfeatures: f.subfeatures,
        tasks: t.tasks,
        counts: t.counts,
        // Gelombang, jalur kritis, bobot pemblokir, dan tonggak per fitur —
        // dihitung server dari graf dependensi, jadi gambar di layar dan
        // docs/09-roadmap.md mustahil menyebut urutan yang berbeda.
        roadmap: t.roadmap
      };
    }
  });

  const refreshBoard = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['board', planId] });
    qc.invalidateQueries({ queryKey: ['plan', planId] });
  }, [qc, planId]);

  /**
   * Tulis status tahap ke cache langsung dari jawaban server.
   *
   * Sebelumnya di sini hanya ada invalidateQueries, dan itu tidak sinkron: setelah
   * mengunci sebuah tahap, tampilan sempat memakai data lama sehingga tahap
   * berikutnya masih terlihat terkunci sampai pengguna berpindah tab dan kembali.
   */
  const applyStages = useCallback(
    (stages) =>
      qc.setQueryData(['plan', planId], (old) => (old ? { ...old, plan: { ...old.plan, stages } } : old)),
    [qc, planId]
  );

  // Papan ikut bergerak saat CLI mengubah status task di terminal.
  useEffect(() => {
    return subscribe(`/api/plan/tasks/stream?planId=${planId}`, {
      'tasks.changed': (p) => {
        refreshBoard();
        if (p?.via === 'cli') toast.info(`CLI memperbarui task → ${TASK_STATUS_LABEL[p.status] || p.status}`);
      },
      'tasks.replaced': refreshBoard,
      'features.changed': refreshBoard,
      'features.replaced': refreshBoard,
      'subfeatures.changed': refreshBoard,
      'prd.patched': () => qc.invalidateQueries({ queryKey: ['doc', planId] })
    });
  }, [planId, refreshBoard, qc]);

  // `running` dilaporkan di samping plan, tapi StagesView memperlakukannya sebagai
  // bagian dari keadaan plan — di situlah ia dipakai untuk menyambung kembali.
  const running = planQuery.data?.running || null;
  const plan = planQuery.data?.plan ? { ...planQuery.data.plan, running } : undefined;
  const stageMeta = planQuery.data?.stageMeta || [];
  const board = boardQuery.data || { features: [], subfeatures: [], tasks: [], counts: {} };

  const prdOnly = useMemo(
    () => (plan ? { ...plan, docs: (plan.docs || []).filter((d) => d.path === 'docs/02-prd.md') } : null),
    [plan]
  );

  /* ---------------------------------------------- menyunting node roadmap */

  // Roadmap jadi tempat memetakan fitur, bukan cuma melihat hasilnya. Semua
  // penangan di bawah menyegarkan papan supaya gambar dan dokumen rincian yang
  // ikut tersusun ulang di server selalu sejalan dengan yang tampil.
  const [pilih, setPilih] = useState(null); // { kind, id } node yang sedang dibuka
  // Pandangan peta: urutan eksekusi (bawaan) atau struktur kepemilikan.
  const [petaView, setPetaView] = useState('urutan');

  const selectNode = useCallback((sel) => setPilih(sel), []);

  /**
   * Bawa satu temuan audit ke tab Chat sebagai pesan yang sudah tersusun.
   *
   * Sengaja TIDAK langsung dikirim. Temuan audit hampir selalu menyangkut keputusan
   * produk yang audit itu sendiri nyatakan harus diambil manusia; mengirimkannya
   * otomatis berarti menyerahkan keputusan itu balik ke model.
   */
  const [draftChat, setDraftChat] = useState('');

  const bereskanTemuan = useCallback(
    (f) => {
      setDraftChat(pesanPerbaikan(f));
      navigate(`/plans/${planId}/chat`);
    },
    [navigate, planId]
  );

  const saveNode = useCallback(
    async (node, isi) => {
      try {
        await patch(RUTE_NODE[node.kind](node.id), isi);
        refreshBoard();
        toast.success('Tersimpan');
      } catch (err) {
        toast.error(err.message);
      }
    },
    [refreshBoard]
  );

  const deleteNode = useCallback(
    async (node) => {
      try {
        await del(RUTE_NODE[node.kind](node.id));
        setPilih(null);
        refreshBoard();
      } catch (err) {
        toast.error(err.message);
      }
    },
    [refreshBoard]
  );

  /**
   * Minta saran model untuk satu node.
   *
   * Jawabannya dikembalikan apa adanya ke panel, TIDAK disimpan. Pengguna yang
   * memutuskan field mana yang dipakai, dan masih bisa menyuntingnya lebih dulu.
   */
  const suggestNode = useCallback(
    async (node, { mode, instruksi }) => {
      try {
        return await post('/api/plan/roadmap/suggest', { planId, kind: node.kind, id: node.id, mode, instruksi });
      } catch (err) {
        toast.error(err.message);
        return null;
      }
    },
    [planId]
  );

  // Node baru dibuat dengan judul sementara lalu LANGSUNG dibuka panelnya, bukan
  // lewat window.prompt: judul saja hampir tidak pernah cukup, dan prompt() tidak
  // memberi tempat untuk ringkasan, prioritas, atau kriteria penerimaan.
  const addFeature = useCallback(async () => {
    try {
      const { feature } = await post('/api/plan/features/create', { planId, title: 'Fitur baru', priority: 'SHOULD' });
      refreshBoard();
      setPilih({ kind: 'feature', id: feature.id });
    } catch (err) {
      toast.error(err.message);
    }
  }, [planId, refreshBoard]);

  const addSub = useCallback(
    async (feature) => {
      try {
        const { subfeature } = await post('/api/plan/subfeatures/create', {
          featureId: feature.id,
          title: 'Sub-fitur baru'
        });
        refreshBoard();
        setPilih({ kind: 'subfeature', id: subfeature.id });
      } catch (err) {
        toast.error(err.message);
      }
    },
    [refreshBoard]
  );

  const addTask = useCallback(
    async (feature, sub) => {
      try {
        const { task } = await post('/api/plan/tasks/create', { planId, featureId: feature?.id, title: 'Task baru' });
        if (sub) await post(`/api/plan/tasks/${task.id}/subfeature`, { subfeatureId: sub.id });
        refreshBoard();
        setPilih({ kind: 'task', id: task.id });
      } catch (err) {
        toast.error(err.message);
      }
    },
    [planId, refreshBoard]
  );

  const moveTask = useCallback(
    async (taskId, subfeatureId) => {
      try {
        await post(`/api/plan/tasks/${taskId}/subfeature`, { subfeatureId });
        refreshBoard();
      } catch (err) {
        toast.error(err.message);
      }
    },
    [refreshBoard]
  );

  /**
   * Node yang sedang dibuka, dirakit dari papan.
   *
   * Sengaja diturunkan dari data papan, bukan disalin ke state saat diklik: papan
   * ikut bergerak dari SSE dan dari penyimpanan sendiri, dan salinan yang membeku
   * membuat panel menampilkan isi yang sudah bukan isi yang sebenarnya.
   */
  const nodeTerpilih = useMemo(() => {
    if (!pilih) return null;
    const { kind, id } = pilih;

    if (kind === 'feature') {
      const f = board.features.find((x) => x.id === id);
      if (!f) return null;
      const milik = board.tasks.filter((t) => t.featureId === id);
      const sub = board.subfeatures.filter((sf) => sf.feature_id === id);
      return {
        kind,
        id,
        data: f,
        jalur: plan?.name,
        peringatanHapus: `${milik.length} task di dalamnya TIDAK ikut terhapus — semuanya turun jadi pekerjaan lintas fitur dan bisa dipetakan ulang. ${sub.length} sub-fitur ikut hilang.`
      };
    }

    if (kind === 'subfeature') {
      const sf = board.subfeatures.find((x) => x.id === id);
      if (!sf) return null;
      const f = board.features.find((x) => x.id === sf.feature_id);
      const milik = board.tasks.filter((t) => t.subfeatureId === id);
      return {
        kind,
        id,
        data: sf,
        jalur: f?.title,
        peringatanHapus: `${milik.length} task di dalamnya tidak ikut terhapus — semuanya kembali jadi belum dipetakan.`
      };
    }

    const t = board.tasks.find((x) => x.id === id);
    if (!t) return null;
    const f = board.features.find((x) => x.id === t.featureId);
    const sf = board.subfeatures.find((x) => x.id === t.subfeatureId);
    const bergantung = board.tasks.filter((x) => (x.deps || []).includes(t.code)).map((x) => x.code);
    return {
      kind,
      id,
      data: t,
      jalur: [f?.title, sf?.title].filter(Boolean).join(' → ') || 'Pekerjaan lintas fitur',
      peringatanHapus: bergantung.length
        ? `${bergantung.join(', ')} menyebut ${t.code} sebagai dependensi. Rujukan itu akan menggantung.`
        : `${t.code} hilang dari plan dan dari docs/tasks.json.`
    };
  }, [pilih, board, plan?.name]);

  /** Tambah anak dari dalam panel: sub-fitur untuk fitur, task untuk sub-fitur. */
  const addAnak = useCallback(
    (node) => {
      if (node.kind === 'feature') return addSub(node.data);
      const f = board.features.find((x) => x.id === node.data.feature_id);
      return addTask(f, node.data);
    },
    [addSub, addTask, board.features]
  );

  // Node yang lenyap — dihapus dari tab lain, atau fiturnya dibuang — tidak
  // boleh meninggalkan panel kosong yang menggantung.
  useEffect(() => {
    if (pilih && !nodeTerpilih) setPilih(null);
  }, [pilih, nodeTerpilih]);

  /** Pecah SELURUH fitur sekaligus. Kemajuannya dialirkan supaya tidak menggantung. */
  const [pecah, setPecah] = useState(null);

  async function pecahSemua() {
    setPecah({ index: 0, total: 0, feature: '' });
    try {
      await new Promise((resolve) => {
        streamPost(
          '/api/plan/subfeatures/generate-all',
          { planId },
          {
            start: (d) => setPecah({ index: 0, total: d.total, feature: '' }),
            progress: (d) => setPecah(d),
            skip: (d) => toast.warning(`${d.feature} dilewati — ${d.reason}`),
            done: (d) => {
              toast.success(`${d.berhasil} dari ${d.total} fitur dipecah jadi sub-fitur.`);
              resolve();
            },
            error: (d) => {
              toast.error(d.message);
              resolve();
            },
            close: resolve
          }
        );
      });
    } finally {
      setPecah(null);
      refreshBoard();
    }
  }

  if (planQuery.isLoading) return <Spinner label="Memuat plan…" />;
  if (planQuery.isError) {
    return (
      <FullPageMessage
        title="Plan tidak bisa dibuka"
        body={planQuery.error.message}
        actionLabel="Kembali ke daftar"
        actionTo="/"
      />
    );
  }

  const lockedStages = Object.values(plan.stages).filter((s) => s.status === 'locked').length;

  /**
   * Urai fitur atau task dari dokumen.
   *
   * Menulis ulang daftar task membuang task yang kodenya tidak ada lagi di dokumen.
   * Server menolak dengan 409 kalau yang terbuang termasuk pekerjaan yang sudah
   * dikerjakan atau selesai, dan menyebutkan task mana saja — pertanyaannya diteruskan
   * ke pengguna di sini, bukan diputuskan diam-diam. Dulu penghapusan itu terjadi tanpa
   * satu pun peringatan, dan centang di docs/progress.md ikut hilang.
   */
  async function generate(kind, { force = false } = {}) {
    setGenerating(kind);
    try {
      const path = kind === 'features' ? '/api/plan/features/generate' : '/api/plan/tasks/generate';
      const res = await post(path, force ? { planId, force: true } : { planId });
      refreshBoard();
      const n = (res.features || res.tasks || []).length;
      toast.success(`${n} ${kind === 'features' ? 'fitur' : 'task'} diurai dari ${res.source}`);

      // Graf dependensi dirapikan saat disimpan. Yang dibuang dikatakan, bukan
      // diperbaiki diam-diam — kalau modelnya menulis rujukan yang salah, itu tanda
      // dokumennya perlu dilihat lagi.
      if (res.warnings?.length) {
        toast.warning(`${res.warnings.length} dependensi task dirapikan`, {
          description: res.warnings.slice(0, 3).join(' '),
          duration: 10000
        });
      }
      if (kind === 'features') setBoardTab('fitur');
    } catch (err) {
      if (err.status === 409 && err.data?.detail?.atRisk) {
        setAtRisk({ kind, tasks: err.data.detail.atRisk });
        return;
      }
      toast.error(err.message);
    } finally {
      setGenerating('');
    }
  }

  async function changeStatus(task, status) {
    // Perbarui tampilan lebih dulu supaya kartu tidak "melompat balik" saat diseret.
    qc.setQueryData(['board', planId], (old) =>
      old ? { ...old, tasks: old.tasks.map((t) => (t.id === task.id ? { ...t, status } : t)) } : old
    );
    try {
      await post('/api/plan/tasks/status-by-code', { planId, code: task.code, status });
      refreshBoard();
    } catch (err) {
      toast.error(err.message);
      refreshBoard();
    }
  }

  async function toggleShare() {
    const { shareSlug } = await post(`/api/plans/${planId}/share`, { enabled: !plan.shareSlug });
    qc.invalidateQueries({ queryKey: ['plan', planId] });
    if (shareSlug) setSharing(true);
    else toast.success('Tautan berbagi dimatikan');
  }

  const shareUrl = plan.shareSlug ? `${window.location.origin}/p/${plan.shareSlug}` : '';

  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6">
      <Link to="/" className="btn btn-quiet -ml-2 mb-3 !text-xs">
        <ArrowLeft size={14} />
        Semua plan
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">{plan.name}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
            <span>
              {lockedStages}/{stageMeta.length} tahap terkunci
            </span>
            {board.tasks.length > 0 && (
              <span>
                {board.counts.done || 0}/{board.tasks.length} task selesai
              </span>
            )}
            <span>diperbarui {relativeTime(plan.updatedAt)}</span>
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-ghost" onClick={toggleShare}>
            <Link2 size={14} />
            {plan.shareSlug ? 'Berbagi aktif' : 'Bagikan'}
          </button>
          <a className="btn btn-ghost" href={`/api/plans/${planId}/export`}>
            <Download size={14} />
            Unduh .zip
          </a>
          <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)} aria-label="Hapus plan">
            <Trash2 size={14} />
          </button>
        </div>
      </header>

      <Tabs
        className="mt-5"
        tabs={VIEWS.map((v) => ({
          ...v,
          // Sejak generate tidak lagi mati saat ditinggalkan, pengguna bisa
          // berpindah tab selagi model menulis — dan tanpa penanda ini ia tidak
          // punya cara tahu pekerjaannya masih hidup.
          busy: v.id === 'tahap' && Boolean(running),
          count:
            v.id === 'task' ? board.tasks.length || undefined : v.id === 'wiki' ? plan.docs.length || undefined : undefined
        }))}
        active={view}
        onChange={(id) => navigate(`/plans/${planId}/${id}`)}
      />

      <div className="pt-6">
        {/* Temuan audit berlaku untuk seluruh plan, bukan cuma tab Tahap, jadi ia
            berada di atas semua tab. Pada plan yang lolos audit ia menyusut jadi
            satu baris tipis. */}
        <FindingsBanner planId={planId} onFix={bereskanTemuan} />

        {view === 'tahap' && (
          <StagesView
            plan={plan}
            stageMeta={stageMeta}
            interrogation={planQuery.data.interrogation}
            onStages={applyStages}
            onChanged={() => qc.invalidateQueries({ queryKey: ['plan', planId] })}
          />
        )}

        {view === 'prd' &&
          (prdOnly.docs.length ? (
            <DocsPane plan={prdOnly} initialPath="docs/02-prd.md" />
          ) : (
            <div className="rounded-xl border border-dashed border-line px-4 py-10 text-center">
              <p className="text-sm text-muted">
                PRD belum ada isinya. Bagian Fitur, Alur, Skema, dan Kontrak ditulis di tahap 4 sampai 7.
              </p>
              <button
                type="button"
                className="btn btn-primary mt-4"
                onClick={() => navigate(`/plans/${planId}/tahap`)}
              >
                Buka tab Tahap
              </button>
            </div>
          ))}

        {view === 'task' && (
          <>
            <Tabs
              className="mb-5 !border-0"
              tabs={[
                { id: 'fitur', label: 'Fitur', count: board.features.length || undefined },
                { id: 'kanban', label: 'Kanban', count: board.tasks.length || undefined }
              ]}
              active={boardTab}
              onChange={setBoardTab}
            />
            {boardTab === 'fitur' ? (
              <FeaturesPane
                features={board.features}
                subfeatures={board.subfeatures}
                tasks={board.tasks}
                onGenerate={() => generate('features')}
                onRefresh={refreshBoard}
                onOpenTasks={() => setBoardTab('kanban')}
                generating={generating === 'features'}
              />
            ) : (
              <KanbanBoard
                tasks={board.tasks}
                features={board.features}
                onStatusChange={changeStatus}
                onGenerate={() => generate('tasks')}
                generating={generating === 'tasks'}
              />
            )}
          </>
        )}

        {view === 'roadmap' && (
          <>
            {/* Dua pandangan, dan pemisahannya disengaja.
                "Urutan" menjawab kapan sesuatu boleh dikerjakan — itu pekerjaan
                roadmap. "Struktur" menjawab sesuatu terdiri dari apa saja, dan ia
                tempat terbaik untuk memetakan task ke sub-fitur. Sebelumnya hanya
                yang kedua ada, dan ia dipanggil "Roadmap" padahal tidak punya satu
                pun garis yang berarti "yang ini harus selesai dulu". */}
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-line p-0.5">
                {[
                  ['urutan', 'Urutan eksekusi'],
                  ['struktur', 'Struktur']
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPetaView(id)}
                    className={cx(
                      'flex min-h-7 items-center rounded-md px-2.5 text-xs transition-colors',
                      petaView === id ? 'bg-raised font-medium text-ink' : 'text-muted hover:text-ink'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {petaView === 'struktur' && (
                <>
                  <button type="button" className="btn btn-ghost" onClick={pecahSemua} disabled={Boolean(pecah)}>
                    {pecah ? <Loader2 size={14} className="animate-spin" /> : <ListChecks size={14} />}
                    {pecah
                      ? pecah.total
                        ? `Memecah ${pecah.index}/${pecah.total} — ${pecah.feature}`
                        : 'Menyiapkan…'
                      : 'Pecah semua fitur jadi sub-fitur'}
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={addFeature}>
                    <Plus size={14} />
                    Tambah fitur
                  </button>
                </>
              )}

              <span className="text-xs text-faint">
                {petaView === 'urutan'
                  ? 'Kolom = gelombang pengerjaan · garis = dependensi sungguhan · kuning = lintas fitur'
                  : 'Klik judul node mana pun untuk menyuntingnya · pindahkan task lewat pilihan di barisnya'}
              </span>
            </div>

            {petaView === 'urutan' ? (
              <ExecutionFlow
                features={board.features}
                tasks={board.tasks}
                roadmap={board.roadmap}
                terpilih={pilih}
                onSelect={selectNode}
                panel={
                  nodeTerpilih && (
                    <NodeInspector
                      node={nodeTerpilih}
                      onClose={() => setPilih(null)}
                      onSave={saveNode}
                      onDelete={deleteNode}
                      onSuggest={suggestNode}
                      onAddChild={nodeTerpilih.kind === 'task' ? undefined : addAnak}
                    />
                  )
                }
              />
            ) : (
            <RoadmapFlow
              plan={{ ...plan, counts: board.counts }}
              features={board.features}
              subfeatures={board.subfeatures}
              tasks={board.tasks}
              terpilih={pilih}
              onOpenFeature={() => navigate(`/plans/${planId}/task`)}
              onOpenTasks={() => navigate(`/plans/${planId}/task?tab=kanban`)}
              onAddSub={addSub}
              onAddTask={addTask}
              onMoveTask={moveTask}
              onSelect={selectNode}
              panel={
                nodeTerpilih && (
                  <NodeInspector
                    node={nodeTerpilih}
                    onClose={() => setPilih(null)}
                    onSave={saveNode}
                    onDelete={deleteNode}
                    onSuggest={suggestNode}
                    onAddChild={nodeTerpilih.kind === 'task' ? undefined : addAnak}
                  />
                )
              }
            />
            )}
          </>
        )}

        {view === 'wiki' && <DocsPane plan={plan} />}
        {view === 'konteks' && (
          <ContextPane
            planId={planId}
            repo={plan.repo}
            onChanged={() => qc.invalidateQueries({ queryKey: ['plan', planId] })}
          />
        )}
        {view === 'chat' && <ChatPane planId={planId} onPatched={refreshBoard} draft={draftChat} />}
      </div>

      {/* Server sudah menolak dengan 409 dan menyebutkan task mana yang terancam.
          Keputusannya milik pengguna, bukan milik kode. */}
      <Confirm
        open={Boolean(atRisk)}
        title="Sebagian kemajuan akan hilang"
        body={
          atRisk
            ? `${atRisk.tasks.length} task yang sudah dikerjakan tidak ada lagi kodenya di dokumen dan akan terhapus beserta statusnya: ` +
              `${atRisk.tasks.map((t) => `${t.code} (${TASK_STATUS_LABEL[t.status] || t.status})`).join(', ')}. Lanjutkan?`
            : ''
        }
        confirmLabel="Urai ulang, hapus statusnya"
        onConfirm={async () => {
          const kind = atRisk.kind;
          setAtRisk(null);
          await generate(kind, { force: true });
        }}
        onClose={() => setAtRisk(null)}
      />

      <Confirm
        open={deleting}
        title="Hapus plan"
        body={`Hapus "${plan.name}" beserta seluruh dokumen, fitur, dan task-nya? Tindakan ini tidak bisa dibatalkan.`}
        onConfirm={async () => {
          await del(`/api/plans/${planId}`);
          toast.success('Plan dihapus');
          navigate('/', { replace: true });
        }}
        onClose={() => setDeleting(false)}
      />

      <Modal open={sharing} onClose={() => setSharing(false)} title="Tautan berbagi" width={520}>
        <p className="text-sm leading-relaxed text-muted">
          Siapa pun yang punya tautan ini bisa membaca dokumen, fitur, dan task plan — tanpa perlu akun. Mereka
          tidak bisa mengubah apa pun.
        </p>
        <div className="mt-4 flex items-center gap-2">
          <input readOnly value={shareUrl} className="field font-mono !text-xs" onFocus={(e) => e.target.select()} />
          <CopyButton text={shareUrl} className="!border !border-line shrink-0" />
        </div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            className="btn btn-danger"
            onClick={async () => {
              await toggleShare();
              setSharing(false);
            }}
          >
            Matikan berbagi
          </button>
        </div>
      </Modal>
    </div>
  );
}
