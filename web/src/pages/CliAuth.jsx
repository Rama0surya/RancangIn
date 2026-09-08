import { useState } from 'react';
import { CheckCircle2, Terminal } from 'lucide-react';
import { post } from '../lib/api.js';
import { Field, ErrorNote } from '../components/ui.jsx';

export default function CliAuth() {
  const [code, setCode] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await post('/api/cli/approve', { userCode: code.trim().toUpperCase(), name: 'CLI' });
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md px-4 py-12">
      <div className="mb-6 text-center">
        <span className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-xl bg-raised ring-1 ring-line">
          <Terminal size={17} />
        </span>
        <h1 className="text-lg font-semibold tracking-tight">Hubungkan CLI</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          Jalankan <code className="rounded bg-raised px-1.5 py-0.5 text-xs">rancang login</code> di terminal, lalu
          masukkan kode yang muncul di sana.
        </p>
      </div>

      {done ? (
        <div className="card flex flex-col items-center p-6 text-center">
          <CheckCircle2 size={22} className="mb-3 text-ok" />
          <p className="text-sm font-medium">CLI terhubung</p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            Kembali ke terminal — token sudah dijemput otomatis. Kamu bisa menutup halaman ini.
          </p>
          <button
            type="button"
            className="btn btn-ghost mt-4"
            onClick={() => {
              setDone(false);
              setCode('');
            }}
          >
            Hubungkan perangkat lain
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="card space-y-4 p-5">
          <Field label="Kode dari terminal" hint="Delapan karakter, misalnya K7QF-M2XR." htmlFor="code">
            <input
              id="code"
              className="field text-center font-mono text-lg tracking-[0.25em] uppercase"
              placeholder="XXXX-XXXX"
              maxLength={9}
              autoFocus
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          </Field>

          <ErrorNote>{error}</ErrorNote>

          <button type="submit" className="btn btn-primary w-full justify-center" disabled={busy || code.length < 8}>
            Setujui perangkat
          </button>
        </form>
      )}

      <p className="mt-5 text-center text-xs leading-relaxed text-faint">
        Setelah terhubung, CLI bisa menarik dokumen ke repo dan menandai task selesai — perubahannya langsung
        terlihat di Kanban dan roadmap.
      </p>
    </div>
  );
}
