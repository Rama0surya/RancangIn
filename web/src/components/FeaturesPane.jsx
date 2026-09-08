import { useState } from 'react';
import { toast } from 'sonner';
import { Boxes, ChevronRight, Loader2, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { post, patch, del } from '../lib/api.js';
import { EmptyState, StatusDot, Confirm } from './ui.jsx';

// MUST bukan "bahaya", jadi jangan merah. Emas = paling penting, biru = menyusul,
// abu = nanti. Merah disimpan khusus untuk keadaan yang benar-benar gagal.
const PRIORITY_TINT = {
  MUST: 'var(--accent)',
  SHOULD: 'var(--info)',
  LATER: 'var(--faint)'
};

function FeatureCard({ feature, subfeatures, tasks, onRefresh, onOpenTasks }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const done = tasks.filter((t) => t.status === 'done').length;

  async function generateSubfeatures() {
    setBusy(true);
    try {
      const { subfeatures: made, model } = await post('/api/plan/subfeatures/generate', { featureId: feature.id });
      onRefresh();
      setExpanded(true);
      toast.success(`${made.length} sub-fitur disusun oleh ${model}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    await patch(`/api/plan/features/${feature.id}`, {
      status: feature.status === 'accepted' ? 'draft' : 'accepted'
    });
    onRefresh();
  }

  async function remove() {
    await del(`/api/plan/features/${feature.id}`);
    onRefresh();
    toast.success('Fitur dihapus');
  }

  return (
    <article className="card p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="chip !py-0 !text-[0.62rem]" style={{ color: PRIORITY_TINT[feature.priority], borderColor: PRIORITY_TINT[feature.priority] }}>
              {feature.priority}
            </span>
            <h3 className="text-sm font-medium">{feature.title}</h3>
            {feature.status === 'accepted' && (
              <span className="chip !py-0 !text-[0.62rem] !text-ok">
                <StatusDot status="done" size={5} />
                diterima
              </span>
            )}
          </div>

          {feature.summary && (
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-muted">{feature.summary}</p>
          )}
        </div>

        <button type="button" className="btn btn-quiet btn-icon" onClick={() => setConfirming(true)} aria-label="Hapus fitur">
          <Trash2 size={14} />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-[0.68rem] text-faint">
        {tasks.length > 0 && (
          <button type="button" onClick={() => onOpenTasks(feature)} className="-my-1 flex items-center gap-1 py-1.5 hover:text-accent">
            <Boxes size={12} />
            {done}/{tasks.length} task selesai
            <ChevronRight size={11} />
          </button>
        )}
        {subfeatures.length > 0 && (
          <button type="button" onClick={() => setExpanded((v) => !v)} className="-my-1 py-1.5 hover:text-ink">
            {subfeatures.length} sub-fitur {expanded ? '▴' : '▾'}
          </button>
        )}
      </div>

      {expanded && subfeatures.length > 0 && (
        <ul className="mt-3 space-y-2 border-l-2 border-line pl-3">
          {subfeatures.map((s) => (
            <li key={s.id}>
              <p className="text-xs font-medium">{s.title}</p>
              {s.summary && <p className="mt-0.5 text-[0.7rem] leading-relaxed text-muted">{s.summary}</p>}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line pt-3">
        <button type="button" className="btn btn-quiet !py-1 !text-xs" onClick={generateSubfeatures} disabled={busy}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
          {subfeatures.length ? 'Susun ulang sub-fitur' : 'Pecah jadi sub-fitur'}
        </button>
        <button type="button" className="btn btn-quiet !py-1 !text-xs" onClick={accept}>
          {feature.status === 'accepted' ? 'Batalkan terima' : 'Terima fitur'}
        </button>
      </div>

      <Confirm
        open={confirming}
        title="Hapus fitur"
        body={`Hapus "${feature.title}" beserta sub-fitur dan task yang tertaut? PRD tidak ikut berubah.`}
        onConfirm={remove}
        onClose={() => setConfirming(false)}
      />
    </article>
  );
}

export default function FeaturesPane({ features, subfeatures, tasks, onGenerate, onRefresh, onOpenTasks, generating }) {
  if (!features.length) {
    return (
      <EmptyState
        icon={Sparkles}
        title="Fitur belum diurai"
        body="Fitur diambil langsung dari bagian Fitur di PRD hasil tahap 4 — diurai apa adanya, tanpa panggilan model, jadi isinya persis sama dengan yang kamu baca di dokumen."
      >
        <button type="button" className="btn btn-primary" onClick={onGenerate} disabled={generating}>
          {generating && <Loader2 size={14} className="animate-spin" />}
          Urai fitur dari PRD
        </button>
      </EmptyState>
    );
  }

  const subsOf = (featureId) => subfeatures.filter((s) => s.feature_id === featureId);
  const tasksOf = (featureId) => tasks.filter((t) => t.featureId === featureId);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {features.length} fitur diurai dari PRD. Urutan dan prioritasnya mengikuti dokumen.
        </p>
        <button type="button" className="btn btn-ghost" onClick={onGenerate} disabled={generating}>
          {generating && <Loader2 size={14} className="animate-spin" />}
          Urai ulang dari PRD
        </button>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {features.map((f) => (
          <FeatureCard
            key={f.id}
            feature={f}
            subfeatures={subsOf(f.id)}
            tasks={tasksOf(f.id)}
            onRefresh={onRefresh}
            onOpenTasks={onOpenTasks}
          />
        ))}
      </div>
    </div>
  );
}
