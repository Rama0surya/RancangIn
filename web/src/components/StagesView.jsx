import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Check, ChevronDown, Lock, LockOpen, Play, RefreshCw, Send, Square, Wand2 } from 'lucide-react';
import { get, post, patch, subscribe } from '../lib/api.js';
import { extractSection, STATUS_LABEL } from '../lib/doc.js';
import Markdown from './Markdown.jsx';
import InterviewForm from './InterviewForm.jsx';
import ModelPicker from './ModelPicker.jsx';
import ChangePanel from './ChangePanel.jsx';
import { StatusDot, Spinner, ErrorNote, cx } from './ui.jsx';

/** Model menandai interogasi selesai dengan kalimat "Cukup. Lanjut ke tahap Brief." */
const looksFinished = (text) => /\bcukup\b[\s\S]{0,60}\blanjut\b/i.test(String(text || ''));

/** Tangga tahap. Tahap terkunci tidak bisa diklik. */
function Ladder({ stageMeta, stages, active, onPick }) {
  return (
    <nav className="ladder flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
      {stageMeta.map((s) => {
        const st = stages[s.id] || { status: 'todo', open: false };
        const disabled = !st.open;
        return (
          <button
            key={s.id}
            type="button"
            disabled={disabled}
            aria-current={active === s.id}
            onClick={() => onPick(s.id)}
            className={cx(
              'flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors lg:w-full',
              active === s.id ? 'bg-raised' : 'hover:bg-raised',
              disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent'
            )}
          >
            <span
              className={cx(
                'grid h-6 w-6 shrink-0 place-items-center rounded-md text-[0.7rem] font-semibold tabular-nums',
                st.status === 'locked' ? 'bg-accent text-on-accent' : 'bg-raised text-muted ring-1 ring-line'
              )}
            >
              {st.status === 'locked' ? <Check size={13} /> : s.no}
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm leading-tight font-medium">
                <StatusDot status={st.status} size={6} />
                {s.title}
              </span>
              <span
                className={cx(
                  'mt-0.5 hidden text-[0.68rem] lg:block',
                  st.stale && !disabled ? 'text-warn' : 'text-faint'
                )}
              >
                {disabled
                  ? 'Menunggu tahap sebelumnya'
                  : st.stale
                    ? 'Perlu dijalankan ulang'
                    : STATUS_LABEL[st.status]}
              </span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export default function StagesView({ plan, stageMeta, interrogation, onStages, onChanged }) {
  const qc = useQueryClient();
  const firstOpen = stageMeta.find((s) => plan.stages[s.id]?.status !== 'locked') || stageMeta[0];

  const [activeId, setActiveId] = useState(firstOpen.id);
  const [refine, setRefine] = useState('');
  const [refineOpen, setRefineOpen] = useState(false);
  const [reply, setReply] = useState('');
  const [stream, setStream] = useState(null);
  const [error, setError] = useState('');
  const [pendingAuto, setPendingAuto] = useState(null); // tahap yang antre dijalankan otomatis

  // Melepas langganan aliran, BUKAN menghentikan pekerjaannya. Perbedaan itu
  // yang membuat generate selamat saat pengguna berpindah tab.
  const detachRef = useRef(null);
  // Job yang aliranya sudah kita tonton, supaya tidak disambung dua kali.
  const attachedRef = useRef('');
  const streamEndRef = useRef(null);
  const headerRef = useRef(null);
  const autoStartedRef = useRef(new Set());
  const runRef = useRef(null);

  const stage = stageMeta.find((s) => s.id === activeId) || stageMeta[0];
  const state = plan.stages[stage.id] || { status: 'todo', open: false };
  const nextStage = stageMeta.find((s) => s.no === stage.no + 1) || null;
  const lockedCount = stageMeta.filter((s) => plan.stages[s.id]?.status === 'locked').length;

  const docQuery = useQuery({
    queryKey: ['doc', plan.id, stage.file],
    queryFn: () => get(`/api/plans/${plan.id}/doc?path=${encodeURIComponent(stage.file)}`),
    enabled: Boolean(stage.file) && state.status !== 'todo'
  });

  const content = stage.file ? extractSection(docQuery.data?.content || '', stage.section) : '';

  // Katalog model beserta kesehatannya, plus asal-usul pilihan tiap tier untuk
  // plan ini. Diambil sekali per plan dan dipakai ulang oleh semua tahap.
  const modelsQuery = useQuery({
    queryKey: ['models', plan.id],
    queryFn: () => get(`/api/models?planId=${plan.id}`)
  });
  const tierInfo = modelsQuery.data?.tiers?.[stage.tier];

  // Model yang kamu minta untuk tier ini: timpaan plan kalau ada, kalau tidak
  // setelan global. Kosong berarti kamu memang menyerahkannya ke rantai .env.
  const chosenModel = plan.modelOverrides?.[stage.tier] || tierInfo?.global || null;

  // Pengalihan sudah diberitahukan lewat toast saat terjadi, tapi toast hilang
  // dalam beberapa detik — sementara tahap bisa berjalan sendiri ketika kamu
  // sedang melihat layar lain. Tanpa penanda yang menetap, yang tersisa hanyalah
  // "aku pilih A, kok yang jalan B" tanpa keterangan apa pun.
  const modelMismatch = Boolean(chosenModel && state.model && state.model !== chosenModel);

  /**
   * Timpaan model khusus plan ini. Dikirim utuh, bukan digabung di server, supaya
   * memilih "ikut bawaan" benar-benar menghapus timpaannya alih-alih menyisakan
   * nilai lama.
   */
  async function setStageModel(next) {
    try {
      await patch(`/api/plans/${plan.id}`, {
        modelOverrides: { ...(plan.modelOverrides || {}), [stage.tier]: next }
      });
      await Promise.all([qc.invalidateQueries({ queryKey: ['models', plan.id] }), onChanged()]);
      toast.success(
        next
          ? `Tier ${stage.tier} di plan ini memakai ${next}`
          : `Tier ${stage.tier} kembali ikut setelan bawaan`
      );
    } catch (err) {
      toast.error(err.message);
    }
  }

  // Interogasi punya dua gaya, dipilih pengguna saat plan dibuat.
  const isForm = stage.mode === 'chat' && plan.interviewMode === 'form';

  // slice(1) membuang prompt pembuka — benar untuk mode esai, di mana pesan ke-0
  // memang prompt yang dikirim ke model. Untuk mode form ia keliru: pesan pertama
  // di sana bisa jadi satu-satunya pesan "Cukup. Lanjut ke tahap Brief.", dan
  // membuangnya membuat interrogationDone tidak pernah true — tombol utamanya terus
  // menawarkan "Lanjutkan" alih-alih "Kunci & lanjut". Dengan putaran yang kini bisa
  // sampai enam kali, itu jauh lebih sering terlihat.
  const turns = isForm ? interrogation || [] : (interrogation || []).slice(1);
  const lastAnswer = [...turns].reverse().find((m) => m.role === 'assistant');
  const interrogationDone = stage.mode === 'chat' && looksFinished(lastAnswer?.content);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [stream?.text]);

  // Dulu di sini ada cancelRef.current?.() — dan itulah sumber "generate mati saat
  // pindah tab": PlanDetail hanya merender StagesView ketika tab Tahap aktif, jadi
  // berpindah tab meng-unmount komponen ini, membatalkan fetch, dan membunuh
  // panggilan model di server. Sekarang yang ditutup hanya jendelanya.
  useEffect(() => () => detachRef.current?.(), []);

  /* ------------------------------------------------------------- eksekusi */

  /**
   * Buka jendela ke tahap yang sedang berjalan di server.
   *
   * Memakai EventSource lewat subscribe(), bukan fetch: EventSource menyambung
   * ulang sendiri kalau koneksinya putus — persis yang hilang dari jalur lama dan
   * yang membuat laptop tertidur atau tab yang di-discard berarti kehilangan hasil.
   */
  const attach = useCallback(
    (stageId) => {
      detachRef.current?.();
      setError('');

      detachRef.current = subscribe(`/api/plans/${plan.id}/run-stream?stage=${encodeURIComponent(stageId)}`, {
        // Potret keadaan saat ini: teks yang sudah terkumpul selama kita tidak
        // melihat. Inilah yang membuat kembali ke tab Tahap terasa menyambung,
        // bukan mulai dari nol.
        snapshot: (d) => {
          if (!d) {
            setStream(null);
            // Tidak ada apa-apa untuk ditonton. Kalau tidak dilepas di sini,
            // EventSource akan terus menyambung ulang ke aliran yang selalu
            // langsung ditutup server.
            return detachRef.current?.();
          }
          setStream({
            text: d.text || '',
            thinking: d.thinking || '',
            model: d.model || '',
            running: d.status === 'running'
          });
          if (d.status === 'error' && d.error) setError(d.error);
          if (d.status !== 'running') detachRef.current?.();
        },
        model: (d) => setStream((s) => ({ ...(s || { text: '', thinking: '' }), model: d.model, running: true })),
        fallback: (d) =>
          toast.warning(`${d.from} tidak dipakai — ${d.reason}`, {
            description: `Beralih ke ${d.to}.`,
            duration: 8000
          }),
        delta: (d) => setStream((s) => ({ ...(s || { thinking: '', model: '', running: true }), text: (s?.text || '') + d.t })),
        reasoning: (d) => setStream((s) => ({ ...(s || { text: '', model: '', running: true }), thinking: (s?.thinking || '') + d.t })),
        restart: (d) => {
          setStream({ text: '', thinking: '', model: d.model, running: true });
          toast.info(`Model dialihkan ke ${d.model}`);
        },
        done: async (d) => {
          setStream((s) => (s ? { ...s, running: false } : null));
          setRefine('');
          setRefineOpen(false);
          setReply('');

          if (d.stages) onStages(d.stages);

          await Promise.all([
            qc.invalidateQueries({ queryKey: ['doc', plan.id] }),
            qc.invalidateQueries({ queryKey: ['interview', plan.id] }),
            onChanged()
          ]);
          setStream(null);

          if (d.truncated) toast.warning('Jawaban model terpotong batas panjang. Pertimbangkan menaikkan MAX_TOKENS.');
        },
        error: (d) => {
          setStream((s) => (s ? { ...s, running: false } : null));
          setError(d.message);
        },
        // Terbit sekali saat job benar-benar berakhir, apa pun hasilnya. Dipakai
        // untuk membereskan keadaan "berjalan" kalau aliran tutup tanpa `done`.
        //
        // Melepas langganan di sini penting: EventSource menyambung ulang sendiri,
        // jadi aliran yang sudah selesai akan dibuka-tutup terus tiap beberapa
        // detik sampai jobnya dibuang server kalau tidak dihentikan dari sini.
        finished: (d) => {
          setStream((s) => (s ? { ...s, running: false } : null));
          if (d?.status === 'stopped') setStream(null);
          onChanged();
          detachRef.current?.();
        }
      });
    },
    [plan.id, onStages, onChanged, qc]
  );

  const run = useCallback(
    async (mode, message) => {
      setError('');
      setStream({ text: '', thinking: '', model: '', running: true });

      try {
        const { job } = await post(`/api/plans/${plan.id}/run`, { stage: stage.id, mode, message });
        // Ditandai sudah disambung supaya refetch plan berikutnya — yang akan
        // melaporkan job ini sebagai "sedang berjalan" — tidak menyambung kedua kali.
        if (job?.jobId) attachedRef.current = job.jobId;
        attach(stage.id);
      } catch (err) {
        setStream(null);
        setError(err.message);
      }
    },
    [plan.id, stage.id, attach]
  );

  runRef.current = run;

  // Menyambung kembali ke tahap yang masih berjalan.
  //
  // Dijalankan saat komponen dipasang dan setiap kali server melaporkan tahap lain
  // yang sedang jalan. Inilah sisi klien dari perbaikan "pindah tab": kembali ke
  // tab Tahap memasang ulang komponen ini, dan yang pertama ia lakukan adalah
  // bertanya "ada yang masih jalan?" lalu ikut menontonnya.
  useEffect(() => {
    const runningStage = plan.running?.stage;
    if (!runningStage) return;
    if (attachedRef.current === plan.running.jobId) return;

    attachedRef.current = plan.running.jobId;
    setActiveId(runningStage);
    attach(runningStage);
  }, [plan.running?.stage, plan.running?.jobId, attach]);

  // Plan yang baru dibuat langsung memulai interogasinya sendiri. Pengguna sudah
  // menekan "Buat plan" — menyuruhnya menekan "Mulai interogasi" sekali lagi hanya
  // menambah satu langkah tanpa keputusan baru. Hanya berlaku kalau BELUM ADA satu
  // tahap pun yang tersentuh, jadi membuka plan lama tidak memicu apa-apa.
  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;

    const first = stageMeta[0];
    const fresh = stageMeta.every((s) => (plan.stages[s.id]?.status || 'todo') === 'todo');
    if (fresh && plan.stages[first.id]?.open) setPendingAuto(first.id);
  }, [stageMeta, plan.stages]);

  // Setelah sebuah tahap dikunci, tahap berikutnya langsung berjalan sendiri.
  // Hanya untuk tahap yang belum pernah dijalankan, supaya draf yang sudah ada
  // tidak tertimpa diam-diam.
  useEffect(() => {
    if (pendingAuto !== stage.id) return;

    if (!state.open || state.status !== 'todo') {
      setPendingAuto(null);
      return;
    }
    if (autoStartedRef.current.has(stage.id) || stream?.running) return;

    autoStartedRef.current.add(stage.id);
    setPendingAuto(null);
    runRef.current('run');
  }, [pendingAuto, stage.id, state.open, state.status, stream?.running]);

  function goToStage(id, { auto = false } = {}) {
    // Melepas langganan saja. Tahap yang ditinggalkan tetap menyelesaikan
    // pekerjaannya di server dan bisa disambung lagi nanti.
    detachRef.current?.();
    setStream(null);
    setError('');
    setRefine('');
    setRefineOpen(false);
    setReply('');
    setActiveId(id);
    if (auto) setPendingAuto(id);
    // Tahap berikutnya dibuka dari atas, bukan dari posisi gulir tahap sebelumnya.
    requestAnimationFrame(() => headerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  async function toggleLock(locked) {
    try {
      const { stages } = await post(`/api/plans/${plan.id}/lock`, { stage: stage.id, locked });
      // Cache diisi dari jawaban server, bukan lewat invalidate. Inilah yang dulu
      // membuat tahap berikutnya masih terlihat terkunci sampai halaman dipindah.
      onStages(stages);

      if (!locked) {
        toast.info('Kunci dibuka. Tahap sesudahnya ikut terbuka kembali.');
        return;
      }

      if (nextStage) {
        toast.success(`${stage.title} dikunci. Menjalankan ${nextStage.title}…`);
        goToStage(nextStage.id, { auto: true });
      } else {
        toast.success(`${stageMeta.length} tahap selesai. Lanjut ke tab Fitur & Task.`);
        onChanged();
      }
    } catch (err) {
      toast.error(err.message);
    }
  }

  const busy = stream?.running;
  const hasOutput = stage.mode === 'chat' ? (isForm ? state.status !== 'todo' : turns.length > 0) : Boolean(content);

  return (
    <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside className="lg:sticky lg:top-20 lg:self-start">
        <div className="mb-2 hidden lg:block">
          <div className="mb-1.5 flex items-baseline justify-between">
            <span className="eyebrow">
              Tahap {stage.no} dari {stageMeta.length}
            </span>
            <span className="font-mono text-[0.68rem] tabular-nums text-faint">
              {lockedCount}/{stageMeta.length}
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-raised">
            <div
              className="h-full rounded-full bg-accent transition-all duration-300"
              style={{ width: `${(lockedCount / stageMeta.length) * 100}%` }}
            />
          </div>
        </div>
        <Ladder stageMeta={stageMeta} stages={plan.stages} active={activeId} onPick={(id) => goToStage(id)} />
      </aside>

      <section className="min-w-0">
        {/* Panel ini menentukan sendiri kapan ia tampil. Menjaganya dari luar
            dengan syarat "semua tahap terkunci" pernah dicoba, dan akibatnya
            justru kebalikan dari yang dimaksud: menjalankan ulang satu tahap
            membuatnya jadi draf, syaratnya gugur, dan panelnya hilang tepat
            ketika perubahan sedang berjalan — bersama tampilan kemajuan dan
            tombol batalnya. */}
        <ChangePanel
          planId={plan.id}
          stageMeta={stageMeta}
          onStages={onStages}
          bisaAjukan={stageMeta.every((s) => plan.stages[s.id]?.status === 'locked')}
        />

        <header ref={headerRef} className="mb-4 scroll-mt-20">
          <h2 className="text-lg font-semibold tracking-tight">
            {stage.no}. {stage.title}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">{stage.blurb}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.68rem] text-faint">
            <span className="chip">
              <StatusDot status={state.status} size={6} />
              {STATUS_LABEL[state.status]}
            </span>
            {state.stale && (
              <span className="chip !border-warn !text-warn">
                <StatusDot status="cooling" size={6} />
                perlu dijalankan ulang
              </span>
            )}
            {stage.file && <code className="rounded bg-raised px-1.5 py-0.5">{stage.file}</code>}
            <span className="flex items-center gap-1">
              tier {stage.tier}
              <ModelPicker
                compact
                title={`Model untuk tier ${stage.tier}`}
                note={
                  `Pilihan ini berlaku untuk SEMUA tahap yang memakai tier ${stage.tier} di plan ini` +
                  (tierInfo?.use ? ` — ${tierInfo.use} — ` : ' ') +
                  `bukan hanya tahap ${stage.title}. Untuk mengubahnya di seluruh plan, pakai halaman Setelan.`
                }
                value={plan.modelOverrides?.[stage.tier] || null}
                fallbackTo={tierInfo?.global || tierInfo?.env?.[0] || ''}
                fallbackLabel={tierInfo?.global ? 'Ikut setelan global' : 'Ikut .env'}
                fallbackHint={
                  tierInfo?.global
                    ? `Setelan global: ${tierInfo.global}`
                    : `Rantai .env: ${(tierInfo?.env || []).join(' → ')}`
                }
                models={modelsQuery.data?.models || []}
                disabled={busy || state.status === 'locked'}
                onChange={setStageModel}
              />
            </span>
            {state.model &&
              (modelMismatch ? (
                <span className="text-warn">
                  dijalankan {state.model} — bukan {chosenModel} yang kamu pilih
                </span>
              ) : (
                <span>terakhir: {state.model}</span>
              ))}
          </div>
        </header>

        {!state.open ? (
          <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
            Tahap ini masih terkunci. Selesaikan dan kunci dulu:{' '}
            <strong className="text-ink">
              {stage.needs.map((n) => stageMeta.find((s) => s.id === n)?.title).join(', ')}
            </strong>
            .
          </div>
        ) : isForm ? (
          <InterviewForm planId={plan.id} busy={busy} onRestart={() => run('run')} />
        ) : stage.mode === 'chat' ? (
          <ChatStage
            turns={turns}
            stream={stream}
            reply={reply}
            setReply={setReply}
            onStart={() => run('run')}
            onReply={(v) => run('reply', v)}
            busy={busy}
            finished={interrogationDone}
            streamEndRef={streamEndRef}
          />
        ) : (
          <DocStage
            loading={docQuery.isLoading}
            content={content}
            stream={stream}
            streamEndRef={streamEndRef}
            onRun={() => run('run')}
            busy={busy}
          />
        )}

        {error && (
          <div className="mt-4">
            <ErrorNote>{error}</ErrorNote>
          </div>
        )}

        {busy && (
          <button
            type="button"
            className="btn btn-ghost mt-4"
            onClick={async () => {
              // Menutup aliran tidak lagi menghentikan apa pun, jadi pembatalan
              // harus dikatakan ke server secara eksplisit.
              try {
                await post(`/api/plans/${plan.id}/stop`, { stage: stage.id });
              } catch (err) {
                toast.error(err.message);
              }
              detachRef.current?.();
              setStream(null);
            }}
          >
            <Square size={14} />
            Hentikan
          </button>
        )}

        {/* Aksi utama adalah maju ke tahap berikutnya. Permintaan revisi disembunyikan
            sampai diminta, supaya di ujung diskusi yang menonjol "lanjut", bukan "ubah lagi". */}
        {!busy && state.open && hasOutput && (
          <div className="mt-5 border-t border-line pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {state.status === 'locked' ? (
                <>
                  <button type="button" className="btn btn-ghost" onClick={() => toggleLock(false)}>
                    <LockOpen size={14} />
                    Buka kunci
                  </button>
                  {nextStage && plan.stages[nextStage.id]?.open && (
                    <button type="button" className="btn btn-primary" onClick={() => goToStage(nextStage.id)}>
                      Ke tahap {nextStage.title}
                      <ArrowRight size={14} />
                    </button>
                  )}
                  <span className="text-xs text-faint">Membuka kunci juga membuka tahap sesudahnya.</span>
                </>
              ) : isForm && !interrogationDone ? (
                <>
                  {/* Selama model belum menyatakan cukup, aksi utamanya menyerahkan
                      jawaban untuk dinilai — bukan mengunci. Mengunci tetap boleh
                      kalau kamu memang sudah puas. */}
                  <button type="button" className="btn btn-primary" onClick={() => run('continue')}>
                    <ArrowRight size={14} />
                    Lanjutkan
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => toggleLock(true)}>
                    <Lock size={14} />
                    Kunci sekarang
                  </button>
                  <span className="text-xs text-faint">
                    Model membaca jawabanmu, lalu menggali lagi atau menyatakan cukup.
                  </span>
                </>
              ) : (
                <>
                  <button type="button" className="btn btn-primary" onClick={() => toggleLock(true)}>
                    <Lock size={14} />
                    {nextStage ? `Kunci & lanjut ke ${nextStage.title}` : 'Kunci tahap terakhir'}
                  </button>
                  {!isForm && (
                    <button type="button" className="btn btn-quiet" onClick={() => run('run')}>
                      <RefreshCw size={14} />
                      Tulis ulang
                    </button>
                  )}
                  {stage.mode !== 'chat' && (
                    <button
                      type="button"
                      className="btn btn-quiet ml-auto"
                      aria-expanded={refineOpen}
                      onClick={() => setRefineOpen((v) => !v)}
                    >
                      <Wand2 size={14} />
                      Minta perubahan
                      <ChevronDown size={13} className={cx('transition-transform', refineOpen && 'rotate-180')} />
                    </button>
                  )}
                </>
              )}
            </div>

            {refineOpen && state.status !== 'locked' && stage.mode !== 'chat' && (
              <div className="mt-3">
                <label className="label mb-1.5 block" htmlFor="refine">
                  Apa yang mau diubah?
                </label>
                <textarea
                  id="refine"
                  className="field"
                  rows={3}
                  autoFocus
                  placeholder="Contoh: hapus fitur notifikasi email, dan tambahkan peran kasir yang tidak bisa lihat laporan."
                  value={refine}
                  onChange={(e) => setRefine(e.target.value)}
                />
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!refine.trim()}
                    onClick={() => run('refine', refine.trim())}
                  >
                    Terapkan perubahan
                  </button>
                  <span className="text-xs text-faint">
                    Bagian yang tidak terkait permintaan keluar sama persis seperti sebelumnya.
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function StreamBox({ stream, streamEndRef }) {
  if (!stream) return null;

  return (
    <div className="card mt-4 p-4">
      {stream.model && (
        <p className="mb-2 text-[0.68rem] text-faint">
          {stream.running ? 'Menulis dengan' : 'Ditulis oleh'} {stream.model}
        </p>
      )}

      {/* Pertimbangan model ditutup secara bawaan: ia berguna kalau hasilnya
          terasa aneh, tapi bukan yang dicari orang saat membaca hasilnya. */}
      {stream.thinking && (
        <details className="mb-3">
          <summary className="eyebrow inline-flex cursor-pointer list-none items-center py-1 select-none">
            Proses berpikir model
          </summary>
          <div className="stream done mt-1.5 max-h-40 overflow-y-auto !text-[0.72rem] text-muted">
            {stream.thinking}
          </div>
        </details>
      )}

      <div className={cx('stream', !stream.running && 'done')}>{stream.text}</div>
      <div ref={streamEndRef} />
    </div>
  );
}

function ChatStage({ turns, stream, reply, setReply, onStart, onReply, busy, finished, streamEndRef }) {
  if (turns.length === 0 && !stream) {
    return (
      <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center">
        <p className="text-sm text-muted">
          Belum dimulai. Model akan menuliskan asumsinya lebih dulu, lalu bertanya — dan dilarang menulis dokumen
          apa pun di tahap ini.
        </p>
        <button type="button" className="btn btn-primary mt-4" onClick={onStart} disabled={busy}>
          <Play size={14} />
          Mulai interogasi
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="space-y-4">
        {turns.map((m) => (
          <div key={m.id}>
            <p className="eyebrow mb-1.5">{m.role === 'user' ? 'Kamu' : 'Model'}</p>
            {m.role === 'user' ? (
              <div className="card whitespace-pre-wrap p-3 text-sm leading-relaxed">{m.content}</div>
            ) : (
              <Markdown>{m.content}</Markdown>
            )}
          </div>
        ))}
      </div>

      <StreamBox stream={stream} streamEndRef={streamEndRef} />

      {/* Model sudah menyatakan cukup: kotak jawaban diciutkan supaya yang menonjol
          adalah tombol lanjut di bawah, bukan ajakan menjawab lagi. */}
      {finished && !busy && (
        <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-line bg-raised px-3 py-2.5">
          <Check size={15} className="mt-0.5 shrink-0 text-ok" />
          <p className="text-xs leading-relaxed text-muted">
            Model menilai jawabanmu sudah cukup untuk menyusun brief. Kunci tahap ini untuk lanjut — atau tetap
            jawab lagi di bawah kalau masih ada yang ingin diluruskan.
          </p>
        </div>
      )}

      {(turns.length > 0 || stream) && (
        <details className="mt-4" open={!finished}>
          <summary className="eyebrow inline-flex cursor-pointer list-none items-center py-2 select-none">
            {finished ? 'Masih mau menambah jawaban?' : 'Jawabanmu'}
          </summary>
          <textarea
            className="field mt-1.5"
            rows={4}
            placeholder="Jawab per nomor. Boleh singkat, boleh 'belum tahu' — yang penting eksplisit."
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            disabled={busy}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className={finished ? 'btn btn-ghost' : 'btn btn-primary'}
              disabled={busy || !reply.trim()}
              onClick={() => onReply(reply.trim())}
            >
              <Send size={14} />
              Kirim jawaban
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              disabled={busy}
              onClick={() => {
                if (confirm('Hapus transkrip dan mulai interogasi dari awal?')) onStart();
              }}
            >
              <RefreshCw size={14} />
              Ulang dari awal
            </button>
          </div>
        </details>
      )}
    </div>
  );
}

function DocStage({ loading, content, stream, streamEndRef, onRun, busy }) {
  if (loading) return <Spinner />;

  if (!content && !stream) {
    return (
      <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center">
        <p className="text-sm text-muted">Tahap ini belum dijalankan.</p>
        <button type="button" className="btn btn-primary mt-4" onClick={onRun} disabled={busy}>
          <Play size={14} />
          Jalankan tahap ini
        </button>
      </div>
    );
  }

  return (
    <div>
      {content && !stream?.running && (
        <div className="card p-5">
          <Markdown>{content}</Markdown>
        </div>
      )}
      <StreamBox stream={stream} streamEndRef={streamEndRef} />
    </div>
  );
}
