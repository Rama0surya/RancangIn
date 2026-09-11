import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Eraser, MessageSquare, Send, Square } from 'lucide-react';
import { get, del, streamPost } from '../lib/api.js';
import Markdown from './Markdown.jsx';
import { EmptyState, ErrorNote, Spinner, cx } from './ui.jsx';

const SARAN = [
  'Bagian mana yang paling berisiko salah tafsir oleh coding agent?',
  'Tambahkan fitur reset password di bagian Autentikasi.',
  'Apakah ada tabel di skema yang tidak dipakai fitur mana pun?'
];

export default function ChatPane({ planId, onPatched, draft }) {
  const qc = useQueryClient();
  const [input, setInput] = useState(draft || '');
  const [stream, setStream] = useState(null);
  const [error, setError] = useState('');
  const cancelRef = useRef(null);
  const bottomRef = useRef(null);

  const query = useQuery({
    queryKey: ['chat', planId],
    queryFn: () => get(`/api/plan/chat?planId=${planId}`)
  });

  const messages = query.data?.messages || [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, stream?.text]);

  useEffect(() => () => cancelRef.current?.(), []);

  // Datang dari tombol "Bereskan" di panel temuan audit: pesannya sudah tersusun,
  // tapi TIDAK langsung dikirim. Pengguna masih harus membacanya — temuan audit
  // menyangkut keputusan produk, dan mengirimnya otomatis berarti membiarkan model
  // memutuskan hal yang justru dinyatakan harus diputuskan manusia.
  useEffect(() => {
    if (draft) setInput(draft);
  }, [draft]);

  function send(text) {
    const message = text.trim();
    if (!message || stream?.running) return;

    setError('');
    setInput('');
    setStream({ text: '', running: true, pending: message });

    cancelRef.current = streamPost(
      '/api/plan/chat',
      { planId, message },
      {
        delta: (d) => setStream((s) => ({ ...s, text: s.text + d.t })),
        fallback: (d) =>
          toast.warning(`${d.from} tidak dipakai — ${d.reason}`, {
            description: `Beralih ke ${d.to}.`,
            duration: 8000
          }),
        restart: () => setStream((s) => ({ ...s, text: '' })),
        done: (d) => {
          setStream(null);
          qc.invalidateQueries({ queryKey: ['chat', planId] });
          if (d.applied?.length) {
            // Model menyunting PRD; dokumen di tab lain harus dimuat ulang.
            qc.invalidateQueries({ queryKey: ['doc', planId] });
            onPatched?.(d.applied);
            toast.success(`PRD diperbarui: bagian ${d.applied.join(', ')}`);
          }
        },
        error: (d) => {
          setStream(null);
          setError(d.message);
        },
        close: () => setStream((s) => (s ? { ...s, running: false } : null))
      }
    );
  }

  if (query.isLoading) return <Spinner />;

  return (
    <div className="mx-auto flex h-[calc(100vh-14rem)] min-h-100 max-w-3xl flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1">
        {messages.length === 0 && !stream ? (
          <EmptyState
            icon={MessageSquare}
            title="Tanya apa saja tentang PRD ini"
            body="Kalau kamu minta perubahan, aku tidak cuma menjawab — bagian PRD yang bersangkutan langsung ditulis ulang dan tersimpan."
          >
            <div className="flex flex-col gap-1.5">
              {SARAN.map((s) => (
                <button key={s} type="button" className="btn btn-ghost !text-xs" onClick={() => send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </EmptyState>
        ) : (
          messages.map((m) => (
            <div key={m.id}>
              <p className="eyebrow mb-1.5">{m.role === 'user' ? 'Kamu' : 'Rancang'}</p>
              {m.role === 'user' ? (
                <div className="card whitespace-pre-wrap p-3 text-sm leading-relaxed">{m.content}</div>
              ) : (
                <Markdown>{m.content}</Markdown>
              )}
            </div>
          ))
        )}

        {stream && (
          <>
            <div>
              <p className="eyebrow mb-1.5">Kamu</p>
              <div className="card whitespace-pre-wrap p-3 text-sm leading-relaxed">{stream.pending}</div>
            </div>
            <div>
              <p className="eyebrow mb-1.5">Rancang</p>
              <div className={cx('stream', !stream.running && 'done')}>{stream.text}</div>
            </div>
          </>
        )}

        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="mt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}

      <form
        className="mt-4 border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <textarea
          className="field"
          rows={3}
          placeholder="Tanya, minta saran, atau langsung minta edit PRD-nya…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // Enter mengirim; Shift+Enter untuk baris baru.
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(input);
            }
          }}
          disabled={stream?.running}
        />
        <div className="mt-2 flex items-center gap-2">
          <button type="submit" className="btn btn-primary" disabled={stream?.running || !input.trim()}>
            <Send size={14} />
            Kirim
          </button>

          {stream?.running && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                cancelRef.current?.();
                setStream(null);
              }}
            >
              <Square size={14} />
              Hentikan
            </button>
          )}

          {messages.length > 0 && !stream?.running && (
            <button
              type="button"
              className="btn btn-quiet ml-auto !text-xs"
              onClick={async () => {
                if (!confirm('Hapus seluruh percakapan? PRD tidak ikut berubah.')) return;
                await del(`/api/plan/chat?planId=${planId}`);
                qc.invalidateQueries({ queryKey: ['chat', planId] });
              }}
            >
              <Eraser size={13} />
              Bersihkan
            </button>
          )}

          <span className="ml-auto text-[0.65rem] text-faint">Enter kirim · Shift+Enter baris baru</span>
        </div>
      </form>
    </div>
  );
}
