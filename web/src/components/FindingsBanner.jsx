import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ChevronDown, ChevronRight, HelpCircle, Loader2, Scale, ShieldCheck, Wrench } from 'lucide-react';
import { get, post } from '../lib/api.js';
import { cx } from './ui.jsx';

/**
 * Temuan audit, ditampilkan di mana pun pengguna berada di dalam plan.
 *
 * Gerbang kunci sudah lama menghitung temuan [BLOCKER] dan menolak mengunci tahap
 * Audit selama masih ada. Yang tidak ada adalah tempat untuk MELIHATNYA: pengguna
 * menerima satu kalimat galat di toast, lalu harus membuka dokumen audit 10 KB,
 * membacanya sampai habis, dan menyusun sendiri perbaikannya di tab Chat.
 *
 * Pada uji nyata alur perencanaan berhenti persis di sini — 4 temuan, nol petunjuk
 * langkah berikutnya. Panel ini yang menutup jarak itu: tiap temuan bisa dibuka,
 * dan tombolnya menyiapkan pesan perbaikan yang sudah lengkap ke tab Chat.
 */

const NADA = {
  BLOCKER: { warna: 'text-bad border-bad/40 bg-bad/5', label: 'Menghentikan pekerjaan' },
  WARN: { warna: 'text-warn border-warn/40 bg-warn/5', label: 'Perlu diperiksa' },
  INFO: { warna: 'text-muted border-line bg-raised', label: 'Catatan' }
};

/**
 * Pesan perbaikan yang sudah lengkap, siap dikirim ke tab Chat.
 *
 * Dua cabangnya disebut EKSPLISIT, dan urutannya penting. Versi pertama pesan ini
 * hanya menekankan "jangan mengarang kalau butuh keputusan" — dan terukur: dari
 * tiga temuan, NOL menghasilkan tambalan. Salah satunya bahkan dijawab "isi yang
 * hilang bisa direkonstruksi seluruhnya dari bagian Alur Pengguna", lalu model
 * berhenti di situ tanpa menambal apa pun. Ia tahu perbaikannya dan tetap tidak
 * mengerjakannya, karena yang ditekankan padanya cuma kapan harus berhenti.
 */
export function pesanPerbaikan(f) {
  return [
    'Audit menemukan ini dan aku mau kamu bereskan di PRD:',
    '',
    `[${f.severity}] ${f.title}`,
    '',
    f.body,
    '',
    'Ada dua kemungkinan, pilih yang benar:',
    '',
    'A. Perbaikannya TIDAK butuh keputusan baru dariku — misalnya isinya bertentangan',
    '   dengan bagian lain dokumen ini, terpotong, atau bisa disusun ulang dari bagian',
    '   yang sudah ada. Kalau begitu LANGSUNG lampirkan tambalan :::prd-patch berisi',
    '   bagian utuh yang sudah diperbaiki. Jangan cuma menjelaskan caranya — jelaskan',
    '   singkat lalu lampirkan tambalannya.',
    '',
    'B. Perbaikannya menuntut keputusan yang belum pernah kuambil. Jangan dikarang.',
    '   Tanyakan dalam SATU pertanyaan yang jelas beserta pilihan konkretnya, supaya',
    '   aku bisa menjawabnya dalam satu kalimat.'
  ].join('\n');
}

/**
 * Jawaban atas satu temuan audit, disimpan sebagai item Konteks.
 *
 * Inilah yang membuat perbaikan akhirnya menyatu, dan alasannya terukur. Sebelum
 * ini, satu-satunya jalan membereskan temuan adalah menjalankan ulang tahapnya —
 * dan menjalankan ulang berarti mengundi ulang SELURUH bagian itu. Pada uji nyata
 * gerbang audit menahan empat ronde berturut-turut dengan isi yang berganti-ganti
 * (2 → 3 → 2 → 2 temuan) dan tidak pernah konvergen: memperbaiki pertentangan A
 * melahirkan pertentangan B di baris lain yang tadinya sudah bersih.
 *
 * Item Konteks berperilaku berbeda: ia ikut ke SETIAP tahap yang dijalankan
 * sesudahnya. Jadi jawabanmu mengikat, dan tidak ikut terundi bersama dokumennya.
 */
function KeputusanTemuan({ planId, temuan, onTersimpan }) {
  const [jawab, setJawab] = useState('');
  const [kirim, setKirim] = useState(false);
  const [selesai, setSelesai] = useState(false);

  async function simpan() {
    const isi = jawab.trim();
    if (!isi) return;
    setKirim(true);
    try {
      await post('/api/plan/context', {
        planId,
        kind: 'keputusan',
        title: `Keputusan audit: ${temuan.title.slice(0, 110)}`,
        body:
          `Temuan audit [${temuan.severity}]:\n${temuan.title}\n\n${temuan.body}\n\n` +
          `Keputusan pemilik produk — ini yang mengikat, dan mengalahkan apa pun yang ` +
          `tertulis di dokumen sebelumnya:\n${isi}`
      });
      setSelesai(true);
      onTersimpan?.();
      toast.success('Keputusan disimpan. Tahap yang dijalankan sesudah ini akan mengikutinya.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setKirim(false);
    }
  }

  if (selesai) {
    return (
      <p className="mt-3 flex items-center gap-1.5 text-[0.7rem] text-ok">
        <ShieldCheck size={12} />
        Tersimpan sebagai Konteks. Jalankan ulang tahap yang bersangkutan lalu Audit.
      </p>
    );
  }

  return (
    <div className="mt-3 rounded-lg border border-line bg-raised/60 p-2.5">
      <p className="mb-1.5 text-[0.68rem] text-faint">
        Kalau temuan ini menuntut keputusanmu, tulis di sini. Jawabannya ikut ke setiap tahap yang
        dijalankan sesudahnya, jadi ia tidak hilang saat dokumennya disusun ulang.
      </p>
      <textarea
        value={jawab}
        onChange={(e) => setJawab(e.target.value)}
        rows={2}
        placeholder="Mis. Pemilik TIDAK boleh membuka /janji. Ia melihat data lewat Jadwal Hari Ini dan Laporan Bulanan saja."
        className="field w-full !text-[0.72rem]"
      />
      <button
        type="button"
        onClick={simpan}
        disabled={kirim || !jawab.trim()}
        className="btn btn-quiet mt-1.5 !py-1 !text-[0.68rem]"
      >
        {kirim ? <Loader2 size={11} className="animate-spin" /> : <Scale size={11} />}
        Jadikan keputusan
      </button>
    </div>
  );
}

/**
 * Satu keputusan yang menggantung di dokumen, berikut tempat menjawabnya.
 *
 * Jawabannya disimpan sebagai item Konteks, bukan sebagai pesan chat. Bedanya
 * menentukan: item konteks ikut masuk ke SETIAP tahap yang dijalankan sesudahnya,
 * jadi menjalankan ulang tahap Fitur atau Kontrak akan melihat jawaban ini dan
 * berhenti menulis "BELUM DIPUTUSKAN". Jawaban yang cuma jadi pesan chat hilang
 * pengaruhnya begitu tahapnya dijalankan ulang.
 */
function Keputusan({ planId, teks, onTersimpan }) {
  const [jawab, setJawab] = useState('');
  const [kirim, setKirim] = useState(false);
  const [selesai, setSelesai] = useState(false);

  async function simpan() {
    const isi = jawab.trim();
    if (!isi) return;
    setKirim(true);
    try {
      await post('/api/plan/context', {
        planId,
        kind: 'keputusan',
        title: `Keputusan: ${teks.slice(0, 120)}`,
        body: `Pertanyaan yang menggantung di dokumen:\n${teks}\n\nKeputusan pemilik produk:\n${isi}`
      });
      setSelesai(true);
      onTersimpan?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setKirim(false);
    }
  }

  if (selesai) {
    return (
      <li className="flex items-start gap-2 px-4 py-2 text-[0.72rem] text-ok">
        <ShieldCheck size={12} className="mt-0.5 shrink-0" />
        <span>Tercatat sebagai konteks. Jalankan ulang tahap yang terpengaruh supaya ikut terpakai.</span>
      </li>
    );
  }

  return (
    <li className="space-y-1.5 px-4 py-2.5">
      <p className="text-[0.72rem] leading-snug text-muted">{teks}</p>
      <div className="flex gap-1.5">
        <input
          className="field !py-1 !text-[0.72rem]"
          placeholder="Jawab di sini, satu kalimat cukup"
          value={jawab}
          onChange={(e) => setJawab(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && simpan()}
        />
        <button type="button" className="btn btn-quiet shrink-0 !text-[0.68rem]" onClick={simpan} disabled={kirim || !jawab.trim()}>
          Catat
        </button>
      </div>
    </li>
  );
}

export default function FindingsBanner({ planId, onFix }) {
  const [buka, setBuka] = useState(false);
  const [terbuka, setTerbuka] = useState(null);
  const [tabKeputusan, setTabKeputusan] = useState(false);

  const q = useQuery({
    queryKey: ['findings', planId],
    queryFn: () => get(`/api/plans/${planId}/findings`)
  });

  const findings = q.data?.findings || [];
  const keputusan = q.data?.keputusan || [];
  const blocker = findings.filter((f) => f.severity === 'BLOCKER');
  const warn = findings.filter((f) => f.severity === 'WARN');

  // Tidak ada audit sama sekali bukan kabar baik maupun buruk — diam saja.
  if (!findings.length) return null;

  // Tidak ada blocker berarti gerbang terbuka. Dikatakan sekali, tipis, lalu sudah:
  // pemberitahuan hijau yang besar tiap kali membuka plan cuma jadi kebisingan.
  if (!blocker.length) {
    return (
      <div className="mb-4 flex items-center gap-2 rounded-lg border border-ok/30 bg-ok/5 px-3 py-2 text-xs text-ok">
        <ShieldCheck size={14} className="shrink-0" />
        <span>
          Audit lolos — tidak ada temuan yang menghentikan pekerjaan
          {warn.length > 0 && `, ${warn.length} catatan WARN yang boleh dibaca belakangan`}.
        </span>
      </div>
    );
  }

  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-bad/40 bg-bad/5">
      <button
        type="button"
        onClick={() => setBuka((v) => !v)}
        className="flex w-full items-center gap-2.5 px-4 py-3 text-left"
      >
        <AlertTriangle size={16} className="shrink-0 text-bad" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-bad">
            {blocker.length} temuan menghentikan pekerjaan
          </p>
          <p className="mt-0.5 text-xs text-muted">
            Tahap Audit tidak bisa dikunci, dan plan ini belum aman diserahkan ke coding agent.
            {q.data?.keputusanTotal > 0 && ` Ada juga ${q.data.keputusanTotal} keputusan yang menahan penulisan berkas.`}
          </p>
        </div>
        {buka ? <ChevronDown size={16} className="shrink-0 text-muted" /> : <ChevronRight size={16} className="shrink-0 text-muted" />}
      </button>

      {buka && keputusan.length > 0 && (
        <div className="border-t border-bad/20 bg-surface/60">
          <button
            type="button"
            onClick={() => setTabKeputusan((v) => !v)}
            className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs text-muted hover:text-fg"
          >
            <HelpCircle size={13} className="shrink-0 text-warn" />
            <span className="flex-1">
              {q.data.keputusanTotal} keputusan menahan penulisan berkas — jawab di sini, sekali saja
            </span>
            {tabKeputusan ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>

          {tabKeputusan && (
            <>
              <p className="px-4 pb-2 text-[0.68rem] leading-relaxed text-faint">
                Ini pertanyaan yang model sendiri menolak menebaknya. Jawabanmu disimpan sebagai konteks plan,
                jadi setiap tahap yang dijalankan setelah ini akan memakainya.
              </p>
              <ul className="divide-y divide-line/60 border-t border-line/60">
                {keputusan.map((k) => (
                  <Keputusan key={k.teks} planId={planId} teks={k.teks} onTersimpan={() => q.refetch()} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {buka && (
        <ul className="space-y-px border-t border-bad/20">
          {findings.map((f) => {
            const nada = NADA[f.severity] || NADA.INFO;
            const aktif = terbuka === f.no + f.severity;

            return (
              <li key={f.no + f.severity} className="bg-surface/60">
                <div className="flex items-start gap-2 px-4 py-2.5">
                  <span
                    className={cx(
                      'mt-0.5 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[0.56rem] font-bold uppercase tracking-wide',
                      nada.warna
                    )}
                  >
                    {f.severity}
                  </span>

                  <button
                    type="button"
                    onClick={() => setTerbuka(aktif ? null : f.no + f.severity)}
                    className="min-w-0 flex-1 text-left text-xs leading-snug hover:text-accent"
                  >
                    {f.title}
                  </button>

                  {/* Hanya untuk BLOCKER. Menawarkan perbaikan otomatis untuk WARN
                      mengundang perubahan PRD yang tidak diminta siapa pun. */}
                  {f.severity === 'BLOCKER' && onFix && (
                    <button
                      type="button"
                      onClick={() => onFix(f)}
                      title="Siapkan pesan perbaikan di tab Chat"
                      className="btn btn-quiet shrink-0 !py-1 !text-[0.68rem]"
                    >
                      <Wrench size={11} />
                      Bereskan
                    </button>
                  )}
                </div>

                {aktif && (
                  <div className="border-t border-line/60 px-4 py-3">
                    <p className="whitespace-pre-wrap text-[0.72rem] leading-relaxed text-muted">{f.body}</p>
                    <KeputusanTemuan planId={planId} temuan={f} onTersimpan={() => q.refetch()} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
