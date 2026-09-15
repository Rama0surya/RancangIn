import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { Confirm, Field, cx } from './ui.jsx';

/**
 * Panel sunting untuk satu node roadmap.
 *
 * Kartu di kanvas hanya muat judul dan beberapa baris; isi sebenarnya sebuah task
 * — deskripsi, berkas, dependensi, kriteria penerimaan — tidak akan pernah muat di
 * sana. Panel inilah tempat isi itu bisa dilihat utuh dan disunting tangan.
 *
 * Saran AI mengisi FORMULIR, bukan basis data. Pengguna masih harus menekan simpan,
 * dan masih bisa mengubah kata per kata lebih dulu. Saran yang langsung tertulis ke
 * plan menghilangkan satu-satunya tempat pengguna bisa berkata "bukan itu maksudku".
 */

const PRIORITAS = ['MUST', 'SHOULD', 'LATER'];
const STATUS = [
  ['todo', 'Belum'],
  ['doing', 'Dikerjakan'],
  ['done', 'Selesai'],
  ['failed', 'Gagal']
];

// Bentuknya dijaga sejalan dengan BENTUK di server/pipeline/suggest.js. Field yang
// ada di sini tapi tidak di sana tidak akan pernah disarankan model, dan itu
// terlihat wajar di layar — makanya keduanya disebut berpasangan di kedua berkas.
const BENTUK = {
  feature: {
    judul: 'Fitur',
    fields: [
      { k: 'title', label: 'Judul', tipe: 'teks' },
      { k: 'summary', label: 'Ringkasan', tipe: 'panjang', baris: 8 },
      { k: 'priority', label: 'Prioritas', tipe: 'pilihan', opsi: PRIORITAS.map((p) => [p, p]) }
    ]
  },
  subfeature: {
    judul: 'Sub-fitur',
    fields: [
      { k: 'title', label: 'Judul', tipe: 'teks' },
      { k: 'summary', label: 'Ringkasan', tipe: 'panjang', baris: 6, hint: 'Satu kemampuan yang bisa diverifikasi sendiri.' }
    ]
  },
  task: {
    judul: 'Task',
    fields: [
      { k: 'title', label: 'Judul', tipe: 'teks' },
      { k: 'status', label: 'Status', tipe: 'pilihan', opsi: STATUS, tanpaSaran: true },
      { k: 'description', label: 'Deskripsi', tipe: 'panjang', baris: 6 },
      { k: 'verify', label: 'Verifikasi', tipe: 'panjang', baris: 2, hint: 'Perintah atau cara membuktikan task ini benar-benar selesai.' },
      {
        k: 'read',
        label: 'Baca sebelum mengerjakan',
        tipe: 'daftar',
        hint: 'Bagian dokumen yang dibutuhkan task INI saja, satu per baris. Makin sempit makin murah — agent membaca persis ini dan tidak lebih.'
      },
      { k: 'files', label: 'Berkas yang disentuh', tipe: 'daftar' },
      { k: 'deps', label: 'Bergantung pada', tipe: 'daftar', hint: 'Kode task, satu per baris. Contoh: T-01' },
      { k: 'acceptance', label: 'Kriteria penerimaan', tipe: 'daftar' }
    ]
  }
};

const MODE = [
  ['sederhanakan', 'Sederhanakan'],
  ['perjelas', 'Perjelas'],
  ['bebas', 'Sesuai instruksi']
];

const keDaftar = (teks) =>
  String(teks || '')
    .split('\n')
    .map((s) => s.replace(/^\s*[-*]\s*/, '').trim())
    .filter(Boolean);

const keTeks = (v) => (Array.isArray(v) ? v.join('\n') : String(v ?? ''));

/** Isi formulir awal dari node, seragam bentuknya apa pun jenis node-nya. */
function formDari(kind, data) {
  const out = {};
  for (const f of BENTUK[kind].fields) out[f.k] = f.tipe === 'daftar' ? keTeks(data?.[f.k]) : String(data?.[f.k] ?? '');
  return out;
}

export default function NodeInspector({ node, onClose, onSave, onDelete, onSuggest, onAddChild }) {
  const bentuk = BENTUK[node.kind];
  const [form, setForm] = useState(() => formDari(node.kind, node.data));
  const [menyimpan, setMenyimpan] = useState(false);
  const [minta, setMinta] = useState(false);
  const [saran, setSaran] = useState(null);
  const [mode, setMode] = useState('sederhanakan');
  const [instruksi, setInstruksi] = useState('');
  const [konfirmasi, setKonfirmasi] = useState(false);
  const usulanPertama = useRef(null);

  // Tombolnya ada di kaki panel, sementara usulannya menempel pada field-nya
  // masing-masing — yang bisa berada jauh di atas, di bawah textarea ringkasan
  // setinggi delapan baris. Tanpa ini, menekan "Minta saran AI" terlihat seperti
  // tidak terjadi apa-apa.
  useEffect(() => {
    if (saran?.berubah?.length) usulanPertama.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [saran]);

  // Berpindah node harus benar-benar mengosongkan meja: formulir, saran, dan
  // instruksi. Membiarkan saran node sebelumnya menempel di node baru adalah cara
  // cepat menerapkan usulan ke tempat yang salah.
  useEffect(() => {
    setForm(formDari(node.kind, node.data));
    setSaran(null);
    setInstruksi('');
    setMode('sederhanakan');
  }, [node.kind, node.id, node.data]);

  const kotor = useMemo(() => {
    const awal = formDari(node.kind, node.data);
    return bentuk.fields.some((f) => (form[f.k] ?? '').trim() !== (awal[f.k] ?? '').trim());
  }, [form, node, bentuk]);

  const set = (k, v) => setForm((p) => ({ ...p, [k]: v }));

  async function simpan() {
    setMenyimpan(true);
    try {
      const patch = {};
      for (const f of bentuk.fields) patch[f.k] = f.tipe === 'daftar' ? keDaftar(form[f.k]) : form[f.k].trim();
      await onSave(node, patch);
      setSaran(null);
    } finally {
      setMenyimpan(false);
    }
  }

  async function mintaSaran() {
    setMinta(true);
    setSaran(null);
    try {
      const hasil = await onSuggest(node, { mode, instruksi });
      if (hasil) setSaran(hasil);
    } finally {
      setMinta(false);
    }
  }

  /** Pakai satu field dari saran. Mengisi formulir — tidak menyimpan apa pun. */
  const pakai = (k) => {
    const v = saran?.saran?.[k];
    if (v === undefined) return;
    set(k, Array.isArray(v) ? keTeks(v) : String(v));
  };

  const pakaiSemua = () => {
    for (const k of saran?.berubah || []) pakai(k);
  };

  const labelField = (k) => bentuk.fields.find((f) => f.k === k)?.label || k;

  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[26rem] flex-col border-l border-line bg-surface shadow-xl">
      <header className="flex items-start gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          {/* Kode task adalah namanya yang sebenarnya: itu yang dipakai dependensi,
              docs/tasks.json, dan perintah CLI. Tanpa ditampilkan, panel ini tidak
              bisa dicocokkan dengan apa pun di luar layar. */}
          <p className="eyebrow">
            {bentuk.judul}
            {node.data?.code && <span className="ml-1.5 font-mono normal-case text-accent">{node.data.code}</span>}
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold">{node.data?.title || 'Tanpa judul'}</p>
          {node.jalur && <p className="mt-0.5 truncate text-[0.68rem] text-faint">{node.jalur}</p>}
        </div>
        <button type="button" onClick={onClose} className="btn-icon shrink-0" aria-label="Tutup panel">
          <X size={15} />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {bentuk.fields.map((f) => (
          <Field key={f.k} label={f.label} hint={f.hint} htmlFor={`f-${f.k}`}>
            {f.tipe === 'pilihan' ? (
              <select id={`f-${f.k}`} className="field" value={form[f.k]} onChange={(e) => set(f.k, e.target.value)}>
                {f.opsi.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            ) : f.tipe === 'teks' ? (
              <input id={`f-${f.k}`} className="field" value={form[f.k]} onChange={(e) => set(f.k, e.target.value)} />
            ) : (
              <textarea
                id={`f-${f.k}`}
                className="field"
                rows={f.tipe === 'daftar' ? Math.max(2, keDaftar(form[f.k]).length + 1) : f.baris || 4}
                value={form[f.k]}
                onChange={(e) => set(f.k, e.target.value)}
                placeholder={f.tipe === 'daftar' ? 'Satu per baris' : ''}
              />
            )}

            {/* Tombol "pakai" ditempel di field yang bersangkutan, bukan dikumpulkan
                di satu tempat: yang mau dilihat pengguna adalah usulan di sebelah
                isi yang sekarang, bukan daftar terpisah yang harus dicocokkan. */}
            {saran?.berubah?.includes(f.k) && (
              <div
                ref={saran.berubah[0] === f.k ? usulanPertama : undefined}
                className="mt-1.5 rounded-lg border border-accent/40 bg-accent/5 px-2.5 py-2"
              >
                <p className="mb-1 flex items-center gap-1.5 text-[0.62rem] font-semibold uppercase tracking-wide text-accent">
                  <Sparkles size={10} />
                  Usulan
                </p>
                <p className="whitespace-pre-wrap text-[0.72rem] leading-relaxed text-muted">
                  {Array.isArray(saran.saran[f.k]) ? keTeks(saran.saran[f.k]) : saran.saran[f.k]}
                </p>
                <button type="button" onClick={() => pakai(f.k)} className="btn btn-quiet mt-1.5 !py-1 !text-[0.68rem]">
                  Pakai usulan ini
                </button>
              </div>
            )}
          </Field>
        ))}
      </div>

      {/* ------------------------------------------------------- saran AI */}

      <div className="space-y-2 border-t border-line px-4 py-3">
        <div className="flex flex-wrap gap-1.5">
          {MODE.map(([v, l]) => (
            <button
              key={v}
              type="button"
              onClick={() => setMode(v)}
              className={cx(
                'rounded-lg border px-2 py-1 text-[0.68rem] transition-colors',
                mode === v ? 'border-accent text-accent' : 'border-line text-muted hover:text-fg'
              )}
            >
              {l}
            </button>
          ))}
        </div>

        {mode === 'bebas' && (
          <textarea
            className="field !text-xs"
            rows={2}
            value={instruksi}
            onChange={(e) => setInstruksi(e.target.value)}
            placeholder="Mau diubah jadi seperti apa? Tulis di sini."
          />
        )}

        <button type="button" onClick={mintaSaran} disabled={minta} className="btn btn-ghost w-full !text-xs">
          {minta ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          {minta ? 'Meminta saran…' : 'Minta saran AI'}
        </button>

        {saran && (
          <div className="space-y-1.5 text-[0.7rem] leading-relaxed">
            {saran.alasan && <p className="text-muted">{saran.alasan}</p>}

            {/* Model yang menjawab "sudah baik" harus terbaca begitu, bukan sebagai
                saran kosong yang menunggu disetujui. */}
            {saran.berubah?.length ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-faint">Usulan pada {saran.berubah.map(labelField).join(', ')}.</span>
                <button type="button" onClick={pakaiSemua} className="btn btn-quiet !py-1 !text-[0.68rem]">
                  Pakai semua
                </button>
              </div>
            ) : (
              <p className="text-faint">Tidak ada yang diusulkan berubah.</p>
            )}

            {/* Yang ditolak disebut. Saran yang diam-diam dibuang membuat pengguna
                mengira model memang tidak mengusulkannya. */}
            {saran.dibuang?.length > 0 && (
              <ul className="space-y-0.5 text-warn">
                {saran.dibuang.map((d) => (
                  <li key={d}>Diabaikan: {d}</li>
                ))}
              </ul>
            )}

            {saran.model && <p className="text-faint">Model: {saran.model}</p>}
          </div>
        )}
      </div>

      {/* --------------------------------------------------------- tindakan */}

      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        <button type="button" onClick={simpan} disabled={!kotor || menyimpan} className="btn btn-primary !text-xs">
          {menyimpan ? <Loader2 size={13} className="animate-spin" /> : null}
          Simpan
        </button>

        {kotor && (
          <button
            type="button"
            onClick={() => setForm(formDari(node.kind, node.data))}
            className="btn btn-quiet !text-xs"
          >
            <Undo2 size={13} />
            Batalkan
          </button>
        )}

        {onAddChild && (
          <button type="button" onClick={() => onAddChild(node)} className="btn btn-quiet !text-xs">
            {node.kind === 'feature' ? 'Tambah sub-fitur' : 'Tambah task'}
          </button>
        )}

        <button type="button" onClick={() => setKonfirmasi(true)} className="btn btn-quiet ml-auto !text-xs text-bad">
          <Trash2 size={13} />
          Hapus
        </button>
      </footer>

      <Confirm
        open={konfirmasi}
        title={`Hapus ${bentuk.judul.toLowerCase()} ini?`}
        body={node.peringatanHapus || 'Tindakan ini tidak bisa dibatalkan.'}
        onConfirm={() => {
          setKonfirmasi(false);
          onDelete(node);
        }}
        onClose={() => setKonfirmasi(false)}
      />
    </aside>
  );
}
