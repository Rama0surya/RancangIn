import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ChevronDown, Loader2, Plus, RefreshCw } from 'lucide-react';

import { get, patch } from '../lib/api.js';
import Markdown from './Markdown.jsx';
import { Spinner, cx } from './ui.jsx';

// Ketikan disimpan setelah jeda ini. Cukup lama untuk tidak menembak server tiap
// huruf, cukup pendek untuk tidak kehilangan apa pun kalau tab ditutup mendadak.
const TYPING_DEBOUNCE = 600;

function Options({ question, busy, onToggle }) {
  const selected = new Set(question.choices);
  const multi = question.kind === 'multi';

  return (
    <div className="flex flex-wrap gap-1.5">
      {question.options.map((opt) => {
        const on = selected.has(opt);
        return (
          <button
            key={opt}
            type="button"
            className="opt"
            aria-pressed={on}
            disabled={busy}
            onClick={() => onToggle(opt)}
          >
            {on && <Check size={12} />}
            {opt}
          </button>
        );
      })}
      {multi && <span className="self-center text-[0.68rem] text-faint">boleh pilih beberapa</span>}
    </div>
  );
}

function Question({ index, question, busy, onChoices, onText, onSkip, onUseSuggestion }) {
  const [text, setText] = useState(null); // null = belum diketik, pakai nilai server
  const [otherOpen, setOtherOpen] = useState(Boolean(question.answerText));
  const timer = useRef(null);

  const value = text ?? question.answerText;
  const isText = question.kind === 'text';

  useEffect(() => () => clearTimeout(timer.current), []);

  function typeText(next) {
    setText(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onText(next), TYPING_DEBOUNCE);
  }

  function toggle(opt) {
    const has = question.choices.includes(opt);
    if (question.kind === 'multi') {
      onChoices(has ? question.choices.filter((c) => c !== opt) : [...question.choices, opt]);
    } else {
      // Pilihan tunggal: klik yang sama sekali lagi membatalkannya.
      onChoices(has ? [] : [opt]);
    }
  }

  /**
   * Terima saran model sebagai jawaban.
   *
   * Keadaan lokal ikut disetel, bukan hanya server: `value` membaca `text` lebih
   * dulu, jadi tanpa ini isian yang sempat diketik lalu dilewati akan tetap
   * tertampil dan menutupi saran yang baru saja diterima. Untuk pertanyaan
   * berpilihan, saran masuk lewat kolom "Lainnya" — jadi kolomnya dibuka.
   */
  function acceptSuggestion(suggestion) {
    clearTimeout(timer.current);
    setText(suggestion);
    if (!isText) setOtherOpen(true);
    onUseSuggestion(suggestion);
  }

  const answered = question.choices.length > 0 || value.trim().length > 0;

  return (
    <li className={cx('border-t border-line py-4 first:border-t-0 first:pt-0', question.skipped && 'opacity-55')}>
      <div className="flex items-start gap-3">
        <span
          className={cx(
            'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md font-mono text-[0.62rem] font-semibold tabular-nums',
            answered ? 'bg-accent text-on-accent' : 'bg-raised text-muted ring-1 ring-line'
          )}
        >
          {answered ? <Check size={11} /> : index}
        </span>

        <div className="min-w-0 flex-1">
          <p className="text-sm leading-snug font-medium">
            {question.question}
            {!question.required && <span className="ml-1.5 text-[0.68rem] font-normal text-faint">(opsional)</span>}
          </p>
          {question.hint && <p className="mt-1 text-xs leading-relaxed text-muted">{question.hint}</p>}
        </div>

        <button
          type="button"
          className="btn btn-quiet shrink-0 !min-h-8 !px-2 !text-xs"
          disabled={busy}
          onClick={() => onSkip(!question.skipped)}
        >
          {question.skipped ? 'Batal lewati' : 'Lewati'}
        </button>
      </div>

      {/* Melewati pertanyaan tidak lagi meninggalkan lubang. Model sudah menyusun
          jawaban yang akan ia asumsikan; di sini asumsi itu ditunjukkan terus
          terang, dan pengguna boleh menerimanya sekali klik. */}
      {question.skipped && question.suggestion && (
        <div className="mt-3 ml-8 rounded-lg border border-dashed border-line px-3 py-2.5">
          <p className="text-xs leading-relaxed text-muted">
            <span className="text-faint">Model akan menganggap:</span> {question.suggestion}
          </p>
          <button
            type="button"
            className="btn btn-quiet mt-2 !min-h-7 !px-2 !text-xs"
            disabled={busy}
            onClick={() => acceptSuggestion(question.suggestion)}
          >
            <Check size={12} />
            Pakai jawaban ini
          </button>
        </div>
      )}

      <div className="mt-3 pl-8">
        {isText ? (
          <textarea
            className="field"
            rows={3}
            placeholder="Ketik jawabanmu…"
            value={value}
            disabled={busy}
            onChange={(e) => typeText(e.target.value)}
          />
        ) : (
          <>
            <Options question={question} busy={busy} onToggle={toggle} />

            {otherOpen ? (
              <input
                className="field mt-2"
                autoFocus={!question.answerText}
                placeholder="Jawaban lainnya…"
                value={value}
                disabled={busy}
                onChange={(e) => typeText(e.target.value)}
              />
            ) : (
              <button type="button" className="opt opt-add mt-2" disabled={busy} onClick={() => setOtherOpen(true)}>
                <Plus size={12} />
                Lainnya
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export default function InterviewForm({ planId, busy, onRestart }) {
  const qc = useQueryClient();
  const [showOptional, setShowOptional] = useState(false);
  const [saving, setSaving] = useState(0);

  const query = useQuery({
    queryKey: ['interview', planId],
    queryFn: () => get(`/api/plan/interview?planId=${planId}`)
  });

  const questions = query.data?.questions || [];
  const progress = query.data?.progress || { answered: 0, total: 0 };
  const notes = query.data?.notes || [];

  const required = questions.filter((q) => q.required);
  const optional = questions.filter((q) => !q.required);

  /**
   * Autosave. Tampilan diperbarui lebih dulu supaya chip terasa langsung menyala,
   * lalu server dikabari. Kalau gagal, data ditarik ulang dari server — bukan
   * dibiarkan berbeda diam-diam antara layar dan basis data.
   */
  async function save(id, body) {
    qc.setQueryData(['interview', planId], (old) =>
      old
        ? {
            ...old,
            questions: old.questions.map((q) =>
              q.id === id
                ? {
                    ...q,
                    ...(body.choices ? { choices: body.choices, skipped: false } : {}),
                    ...(body.text !== undefined ? { answerText: body.text, skipped: false } : {}),
                    ...(body.skipped !== undefined ? { skipped: body.skipped } : {})
                  }
                : q
            )
          }
        : old
    );

    setSaving((n) => n + 1);
    try {
      const res = await patch(`/api/plan/interview/${id}`, { planId, ...body });
      qc.setQueryData(['interview', planId], (old) =>
        old
          ? { ...old, questions: old.questions.map((q) => (q.id === id ? res.question : q)), progress: res.progress }
          : old
      );
    } catch (err) {
      toast.error(`Gagal menyimpan: ${err.message}`);
      query.refetch();
    } finally {
      setSaving((n) => n - 1);
    }
  }

  if (query.isLoading) return <Spinner label="Memuat pertanyaan…" />;

  if (!questions.length) {
    return (
      <div className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
        Pertanyaan belum tersusun. {busy ? 'Sedang disusun…' : 'Jalankan tahap ini untuk memulai.'}
      </div>
    );
  }

  // onUseSuggestion sengaja memakai jalur yang sama dengan mengetik: menerima saran
  // berarti mengisi jawabannya, dan saveAnswer di server otomatis mencabut status
  // "dilewati" begitu kolomnya ada isinya.
  const render = (q, i) => (
    <Question
      key={q.id}
      index={i + 1}
      question={q}
      busy={busy}
      onChoices={(choices) => save(q.id, { choices })}
      onText={(text) => save(q.id, { text })}
      onSkip={(skipped) => save(q.id, { skipped })}
      onUseSuggestion={(text) => save(q.id, { text })}
    />
  );

  return (
    <div>
      {notes.map((n) => (
        <div key={n.id} className="card mb-4 p-4">
          <Markdown>{n.content}</Markdown>
        </div>
      ))}

      <div className="card p-5">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-3">
          <div>
            <h3 className="text-sm font-semibold">Beberapa pertanyaan</h3>
            <p className="mt-0.5 text-xs text-muted">
              Biar brief-nya lebih akurat. Jawabanmu tersimpan sendiri — tidak perlu menekan apa pun. Yang tidak
              kamu mengerti boleh dilewati; model akan memakai asumsinya sendiri.
            </p>
          </div>
          <span className="flex items-center gap-1.5 text-xs">
            {saving > 0 ? (
              <>
                <Loader2 size={12} className="animate-spin text-muted" />
                <span className="text-muted">Menyimpan…</span>
              </>
            ) : (
              <>
                <Check size={12} className="text-ok" />
                <span className="text-ok">Tersimpan</span>
              </>
            )}
            {/* Dulu "3/9". Sejak jumlah pertanyaan ditentukan model dan bisa
                bertambah tiap putaran, penyebut tetap justru menyesatkan —
                pengguna mengira tinggal enam lagi padahal bisa muncul lagi. */}
            <span className="font-mono tabular-nums text-faint">
              {progress.answered} dari {progress.asked ?? progress.total} terjawab
              {progress.round > 1 && ` · putaran ${progress.round}`}
            </span>
          </span>
        </div>

        <ul>{required.map(render)}</ul>

        {optional.length > 0 && (
          <div className="mt-4 border-t border-line pt-3">
            <button
              type="button"
              className="btn btn-quiet !px-2 !text-xs"
              aria-expanded={showOptional}
              onClick={() => setShowOptional((v) => !v)}
            >
              <ChevronDown size={13} className={cx('transition-transform', showOptional && 'rotate-180')} />
              {showOptional ? 'Sembunyikan' : `Tampilkan ${optional.length} pertanyaan lanjutan`}
            </button>
            {showOptional && <ul className="mt-2">{optional.map((q, i) => render(q, required.length + i))}</ul>}
          </div>
        )}
      </div>

      {onRestart && !busy && (
        <button
          type="button"
          className="btn btn-quiet mt-3 !text-xs"
          onClick={() => {
            if (confirm('Hapus semua pertanyaan dan jawaban, lalu susun ulang dari awal?')) onRestart();
          }}
        >
          <RefreshCw size={13} />
          Susun ulang pertanyaan
        </button>
      )}
    </div>
  );
}
