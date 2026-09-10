import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Info, KeyRound, Plus, Trash2 } from 'lucide-react';
import { get, post, put, del } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { relativeTime, credits } from '../lib/format.js';
import { Field, Modal, Spinner, CopyButton } from '../components/ui.jsx';
import ModelPicker from '../components/ModelPicker.jsx';

function Section({ title, description, children }) {
  return (
    <section className="card p-5">
      <h2 className="text-sm font-semibold">{title}</h2>
      {description && <p className="mt-1 text-xs leading-relaxed text-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function Settings() {
  const { user } = useAuth();
  const qc = useQueryClient();

  const [naming, setNaming] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [freshToken, setFreshToken] = useState('');

  const tokens = useQuery({ queryKey: ['cli-tokens'], queryFn: () => get('/api/auth/cli-tokens') });
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => get('/api/usage') });
  // /api/health membalas 503 kalau ada yang bermasalah, dan itu memang benar —
  // tapi jawabannya tetap berisi keterangan yang perlu ditampilkan di sini.
  const health = useQuery({
    queryKey: ['health'],
    queryFn: async () => {
      try {
        return await get('/api/health');
      } catch (err) {
        if (err.data) return err.data;
        throw err;
      }
    }
  });
  const models = useQuery({ queryKey: ['models'], queryFn: () => get('/api/models') });

  const canEditModels = Boolean(models.data?.canEditGlobal);

  /**
   * Setelan langsung disimpan begitu dipilih — tidak ada tombol "Simpan".
   * Pilihannya cuma satu nilai per tier dan efeknya langsung terlihat di baris
   * yang sama, jadi langkah konfirmasi tambahan tidak menambah kejelasan apa pun.
   */
  async function saveTier(tier, model) {
    const current = Object.fromEntries(
      Object.entries(models.data?.tiers || {}).map(([t, info]) => [t, info.global])
    );
    try {
      await put('/api/settings/models', { models: { ...current, [tier]: model } });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['models'] }),
        qc.invalidateQueries({ queryKey: ['health'] })
      ]);
      toast.success(model ? `Tier ${tier} memakai ${model}` : `Tier ${tier} kembali ikut .env`);
    } catch (err) {
      toast.error(err.message);
    }
  }

  /**
   * Saklar darurat. Bawaannya mati, dan memang harus begitu: model yang dipilih
   * admin adalah satu-satunya yang dipakai, supaya tagihan dan kualitas keluaran
   * bisa diramalkan. Menyalakannya hanya masuk akal sementara — misalnya saat
   * saldo penyedia utama belum terisi dan pekerjaan tetap harus jalan.
   */
  async function saveFallback(on) {
    try {
      await put('/api/settings/fallback', { allowFallback: on });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['models'] }),
        qc.invalidateQueries({ queryKey: ['health'] })
      ]);
      toast.success(on ? 'Cadangan diizinkan sementara' : 'Kembali ke model pilihan saja');
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function createToken(e) {
    e.preventDefault();
    try {
      const { token } = await post('/api/auth/cli-tokens', { name: tokenName || 'CLI' });
      setFreshToken(token);
      setTokenName('');
      setNaming(false);
      qc.invalidateQueries({ queryKey: ['cli-tokens'] });
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Setelan</h1>

      <Section title="Akun">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="label">Nama</dt>
            <dd className="mt-0.5">{user?.name || '—'}</dd>
          </div>
          <div>
            <dt className="label">Email</dt>
            <dd className="mt-0.5 break-all">{user?.email}</dd>
          </div>
          <div>
            <dt className="label">Peran</dt>
            <dd className="mt-0.5">{user?.role === 'admin' ? 'Admin' : 'Pengguna'}</dd>
          </div>
        </dl>
      </Section>

      <Section
        title="Token CLI"
        description="Dipakai perintah rancang di terminal. Cara paling aman adalah menjalankan `rancang login`, yang memakai alur kode perangkat. Token manual di bawah ini berguna untuk CI atau skrip."
      >
        {tokens.isLoading ? (
          <Spinner />
        ) : tokens.data?.tokens?.length ? (
          <ul className="divide-y divide-[var(--line)]">
            {tokens.data.tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-2.5">
                <KeyRound size={14} className="shrink-0 text-faint" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{t.name || 'CLI'}</p>
                  <p className="text-[0.68rem] text-faint">
                    dibuat {relativeTime(t.created_at)}
                    {t.last_used_at ? ` · terakhir dipakai ${relativeTime(t.last_used_at)}` : ' · belum pernah dipakai'}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-quiet btn-icon"
                  aria-label="Cabut token"
                  onClick={async () => {
                    if (!confirm(`Cabut token "${t.name}"? Perangkat yang memakainya langsung kehilangan akses.`)) return;
                    await del(`/api/auth/cli-tokens/${t.id}`);
                    qc.invalidateQueries({ queryKey: ['cli-tokens'] });
                    toast.success('Token dicabut');
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted">Belum ada token.</p>
        )}

        <button type="button" className="btn btn-ghost mt-3" onClick={() => setNaming(true)}>
          <Plus size={14} />
          Buat token baru
        </button>
      </Section>

      {/* Hanya muncul kalau memang ada yang perlu dibereskan. Server yang sehat
          tidak menampilkan bagian ini sama sekali. */}
      {((health.data?.problems?.length || 0) + (health.data?.warnings?.length || 0) > 0) && (
        <Section
          title="Catatan server"
          description="Dibaca dari konfigurasi saat server dinyalakan. Yang bertanda merah membuat sebagian fitur tidak jalan; yang kuning tetap jalan tapi sebaiknya dibereskan."
        >
          <ul className="space-y-2.5">
            {(health.data.problems || []).map((p) => (
              <li key={p} className="flex gap-2.5 text-xs leading-relaxed">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-bad" />
                <span className="text-ink">{p}</span>
              </li>
            ))}
            {(health.data.warnings || []).map((w) => (
              <li key={w} className="flex gap-2.5 text-xs leading-relaxed">
                <Info size={14} className="mt-0.5 shrink-0 text-warn" />
                <span className="text-muted">{w}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section
        title="Model yang dipakai"
        description="Berlaku untuk semua plan. Model yang kamu pilih di sini adalah satu-satunya yang dipakai — kalau ia gagal, permintaannya gagal, bukan diam-diam dikerjakan model lain."
      >
        {models.isLoading ? (
          <Spinner />
        ) : (
          <div className="space-y-4">
            {Object.entries(models.data?.tiers || {}).map(([tier, info]) => (
              <div key={tier}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3">
                  <label className="label" htmlFor={`tier-${tier}`}>
                    {tier}
                  </label>
                  <span className="text-[0.68rem] text-faint">
                    {health.data?.llm?.tierReady?.[tier] > 0
                      ? `${health.data.llm.tierReady[tier]} model siap`
                      : 'tidak ada model siap'}
                  </span>
                </div>
                <ModelPicker
                  id={`tier-${tier}`}
                  title={`Model untuk tier ${tier}`}
                  note={`Dipakai di: ${info.use}. Model yang sedang tidak tersedia tetap bisa dipilih — pilihannya tersimpan dan kembali terpakai begitu penyedianya hidup lagi.`}
                  value={info.global}
                  fallbackTo={info.env?.[0] || ''}
                  fallbackLabel="Ikut .env"
                  fallbackHint={`Rantai .env: ${(info.env || []).join(' → ')}`}
                  models={models.data?.models || []}
                  disabled={!canEditModels}
                  onChange={(next) => saveTier(tier, next)}
                />
                <p className="mt-1.5 text-[0.68rem] leading-relaxed text-faint">{info.use}</p>
              </div>
            ))}

            <div className="rounded-lg border border-line bg-raised px-3 py-2.5">
              <label className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-0.5 shrink-0"
                  checked={Boolean(models.data?.allowFallback)}
                  disabled={!canEditModels}
                  onChange={(e) => saveFallback(e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="text-xs font-medium">Izinkan cadangan sementara</span>
                  <span className="mt-0.5 block text-[0.68rem] leading-relaxed text-muted">
                    Keadaan darurat saja. Saat menyala, permintaan yang gagal jatuh ke rantai model di{' '}
                    <code className="rounded bg-surface px-1">.env</code> alih-alih berhenti — berguna kalau saldo
                    penyedia utama belum terisi. Matikan lagi setelah beres, supaya model yang benar-benar dipakai
                    kembali sama dengan yang kamu pilih di atas.
                  </span>
                </span>
              </label>
            </div>

            {!canEditModels && (
              <p className="text-xs text-muted">
                Hanya admin yang bisa mengubah setelan ini, karena berlaku untuk plan semua orang dan ikut
                menentukan pemakaian kredit bersama. Untuk satu plan saja, ganti modelnya dari baris tahap di
                halaman plan.
              </p>
            )}

            {/* Alamat gateway hanya dikirim server ke admin. Untuk yang lain,
                jumlah model di katalog sudah cukup menjawab "apakah tersambung". */}
            <p className="text-[0.68rem] text-faint">
              {health.data?.llm?.gateway && (
                <>
                  Gateway: <code className="rounded bg-raised px-1">{health.data.llm.gateway}</code> ·{' '}
                </>
              )}
              {models.data?.catalog?.size || 0} model di katalog
            </p>
          </div>
        )}
      </Section>

      <Section title="Pemakaian" description="Dihitung dari setiap panggilan model, termasuk yang gagal dan dialihkan ke cadangan.">
        {usage.isLoading ? (
          <Spinner />
        ) : usage.data?.byModel?.length ? (
          <>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted">
                  <th className="pb-2 font-medium">Model</th>
                  <th className="pb-2 text-right font-medium">Panggilan</th>
                  <th className="pb-2 text-right font-medium">Token prompt</th>
                  <th className="pb-2 text-right font-medium">Kredit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {usage.data.byModel.map((m) => (
                  <tr key={m.model}>
                    <td className="py-1.5 font-mono text-[0.7rem]">{m.model}</td>
                    <td className="py-1.5 text-right tabular-nums">{m.calls}</td>
                    <td className="py-1.5 text-right tabular-nums">{m.prompt_tokens.toLocaleString('id')}</td>
                    <td className="py-1.5 text-right tabular-nums">{credits(m.credits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-[0.68rem] text-faint">
              Total {usage.data.totals.calls} panggilan · {credits(usage.data.totals.credits)} kredit
            </p>
          </>
        ) : (
          <p className="text-xs text-muted">Belum ada panggilan model.</p>
        )}
      </Section>

      <Modal open={naming} onClose={() => setNaming(false)} title="Token CLI baru">
        <form onSubmit={createToken} className="space-y-4">
          <Field label="Nama" hint="Supaya kamu tahu perangkat mana yang memakainya." htmlFor="tn">
            <input
              id="tn"
              className="field"
              placeholder="Laptop kerja"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setNaming(false)}>
              Batal
            </button>
            <button type="submit" className="btn btn-primary">
              Buat
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(freshToken)} onClose={() => setFreshToken('')} title="Simpan token ini sekarang" width={560}>
        <p className="text-sm leading-relaxed text-muted">
          Server hanya menyimpan hash-nya, jadi nilai ini tidak bisa ditampilkan lagi setelah kamu menutup kotak ini.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <input readOnly value={freshToken} className="field font-mono !text-xs" onFocus={(e) => e.target.select()} />
          <CopyButton text={freshToken} className="!border !border-line shrink-0" />
        </div>
        <p className="mt-3 text-xs text-muted">
          Pakai lewat variabel lingkungan: <code className="rounded bg-raised px-1">RANCANG_TOKEN=…</code>
        </p>
      </Modal>
    </div>
  );
}
