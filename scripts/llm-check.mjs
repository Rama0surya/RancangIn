#!/usr/bin/env node
// Periksa layer LLM terhadap gateway sungguhan: katalog, kesehatan tier, streaming,
// keluaran JSON, dan pencadangan otomatis saat model pertama mati.
//
// Jalankan: node scripts/llm-check.mjs

import { CFG } from '../server/config.js';
import {
  warmUp,
  tierReport,
  catalogInfo,
  streamTier,
  completeTier,
  usageSummary,
  globalPrefs,
  setGlobalPrefs,
  allowFallback,
  setAllowFallback
} from '../server/llm/router.js';
import { extractJson } from '../server/llm/json.js';
import { closeDb } from '../server/db.js';

const line = (s = '') => console.log(s);
const head = (s) => line(`\n\x1b[1m${s}\x1b[0m`);

let failures = 0;
const ok = (m) => line(`  \x1b[32mok\x1b[0m    ${m}`);
const bad = (m) => {
  failures++;
  line(`  \x1b[31mGAGAL\x1b[0m ${m}`);
};

head('konfigurasi');
line(`  gateway  : ${CFG.baseUrl}`);
line(`  provider : ${CFG.provider}`);
line(`  api key  : ${CFG.apiKey ? CFG.apiKey.slice(0, 12) + '…' : '(kosong)'}`);
if (CFG.problems.length) for (const p of CFG.problems) line(`  catatan  : ${p}`);

head('katalog model');
await warmUp();
const cat = catalogInfo();
if (cat.loaded) ok(`${cat.size} model terbaca dari gateway`);
else bad(`katalog gagal diambil — ${cat.error}`);

head('kesehatan tier');
const report = tierReport();
for (const [tier, models] of Object.entries(report)) {
  const usable = models.filter((m) => m.inCatalog !== false && !m.cooling);
  line(`  ${tier.padEnd(10)} ${usable.length}/${models.length} siap`);
  for (const m of models) {
    const mark = m.inCatalog === false ? '× tidak di katalog' : m.cooling ? `· dingin ${m.coolingSeconds}s` : '✓';
    line(`      ${mark.padEnd(20)} ${m.model}`);
  }
  if (!usable.length) bad(`tier "${tier}" tidak punya model siap pakai`);
}

head('streaming (tier fast)');
try {
  let chunks = 0;
  let text = '';
  let model = '';
  for await (const ev of streamTier({
    tier: 'fast',
    system: 'Jawab sesingkat mungkin, tanpa basa-basi.',
    messages: [{ role: 'user', content: 'Sebutkan tiga warna primer, dipisah koma.' }],
    maxTokens: 200,
    purpose: 'llm-check:stream'
  })) {
    if (ev.type === 'model') model = ev.model;
    else if (ev.type === 'delta') {
      chunks++;
      text += ev.text;
    } else if (ev.type === 'restart') line(`      (model pertama gagal, pindah ke ${ev.model})`);
  }
  if (chunks > 0 && text.trim()) ok(`${model} — ${chunks} potongan, "${text.trim().slice(0, 60)}"`);
  else bad('tidak ada teks yang diterima');
} catch (err) {
  bad(`streaming gagal — ${err.message}`);
}

head('keluaran JSON terstruktur (tier fast)');
try {
  const { text, model } = await completeTier({
    tier: 'fast',
    system: 'Kamu mengembalikan JSON saja, tanpa penjelasan.',
    messages: [
      { role: 'user', content: 'Balas JSON dengan bentuk {"fitur":["a","b","c"]} berisi tiga nama fitur aplikasi kasir.' }
    ],
    maxTokens: 400,
    purpose: 'llm-check:json'
  });
  const parsed = extractJson(text);
  if (parsed && typeof parsed === 'object') ok(`${model} — ${JSON.stringify(parsed).slice(0, 90)}`);
  else bad(`JSON tidak berbentuk objek: ${text.slice(0, 100)}`);
} catch (err) {
  bad(`JSON gagal — ${err.message}`);
}

head('pencadangan saat model pertama gagal');

// Dua bentuk kegagalan yang benar-benar terjadi di gateway ini, keduanya harus
// dilewati diam-diam ke model cadangan:
//   429  kuota penyedia habis (openai/* tanpa kredit)
//   400  model menolak bentuk body apa pun (semua varian -thinking dan -agentic)
const SKENARIO = [
  ['kuota habis (429)', 'openai/gpt-5.4-mini'],
  ['body ditolak (400)', 'kr/claude-sonnet-4.5-thinking']
];

for (const [label, rusak] of SKENARIO) {
  try {
    CFG.chains.__probe = [rusak, 'kr/claude-haiku-4.5'];
    const { text, model } = await completeTier({
      tier: '__probe',
      messages: [{ role: 'user', content: 'Balas satu kata: siap' }],
      maxTokens: 50,
      purpose: 'llm-check:fallback'
    });
    if (model && model !== rusak && text) ok(`${label.padEnd(20)} ${rusak} -> ${model}`);
    else bad(`${label} tidak mencadang (model=${model})`);
  } catch (err) {
    bad(`${label} melempar error, seharusnya mencadang — ${err.message.slice(0, 110)}`);
  }
}

head('mode strict: pilihan yang mati TIDAK diam-diam diganti');

// Sejak mode strict jadi bawaan, model yang dipilih admin adalah satu-satunya
// yang dicoba. Pemeriksaan ini menguji KEDUA arah saklarnya, karena keduanya
// adalah janji ke pemakai:
//
//   strict           pilihan mati -> permintaan GAGAL, dengan pesan yang menyebut
//                    model itu. Diam-diam mengganti model membuat tagihan dan
//                    kualitas keluaran tidak bisa diramalkan.
//   allow_fallback   pilihan mati -> dialihkan, TAPI wajib memberi tahu lewat
//                    event 'fallback' berisi alasannya.
const semula = globalPrefs();
const saklarSemula = allowFallback();
const MATI = 'openai/gpt-5.4-mini'; // ada di katalog, tapi kuotanya habis

async function jalankan() {
  const hasil = { fallback: null, model: '', teks: '', error: null };
  try {
    for await (const ev of streamTier({
      tier: 'fast',
      messages: [{ role: 'user', content: 'Balas satu kata: siap' }],
      maxTokens: 50,
      purpose: 'llm-check:strict'
    })) {
      if (ev.type === 'fallback') hasil.fallback = ev;
      else if (ev.type === 'model') hasil.model = ev.model;
      else if (ev.type === 'delta') hasil.teks += ev.text;
      else if (ev.type === 'end') hasil.model = ev.model;
    }
  } catch (err) {
    hasil.error = err;
  }
  return hasil;
}

try {
  setGlobalPrefs({ ...semula, fast: MATI });

  setAllowFallback(false);
  const ketat = await jalankan();
  if (!ketat.error) bad(`strict: seharusnya gagal, tapi dikerjakan ${ketat.model}`);
  else if (!ketat.error.message.includes(MATI)) bad(`strict: pesan galat tidak menyebut model pilihan — ${ketat.error.message.slice(0, 90)}`);
  else ok(`strict  gagal apa adanya — ${ketat.error.message.slice(0, 70)}`);
  if (ketat.teks.trim()) bad('strict: ada teks keluar padahal model pilihan mati');

  setAllowFallback(true);
  const longgar = await jalankan();
  if (longgar.error) bad(`cadangan: melempar error, seharusnya tetap selesai — ${longgar.error.message.slice(0, 90)}`);
  else if (!longgar.fallback) bad('cadangan: tidak ada event fallback padahal model diganti');
  else if (longgar.fallback.from !== MATI) bad(`cadangan: fallback.from salah — ${longgar.fallback.from}`);
  else if (!longgar.fallback.reason) bad('cadangan: pengalihan tanpa alasan');
  else ok(`cadangan  ${longgar.fallback.from} -> ${longgar.fallback.to} (${longgar.fallback.reason.slice(0, 50)})`);
  if (!longgar.error && longgar.teks.trim()) ok(`cadangan  pekerjaan tetap selesai lewat ${longgar.model}`);
} catch (err) {
  bad(`pemeriksaan strict gagal dijalankan — ${err.message.slice(0, 110)}`);
} finally {
  // Setelan sungguhan tidak boleh berubah gara-gara pemeriksaan.
  setGlobalPrefs(semula);
  setAllowFallback(saklarSemula);
}

head('pemakaian tercatat');
const { totals, byModel } = usageSummary();
line(`  panggilan: ${totals.calls} · prompt: ${totals.prompt_tokens} tok · jawaban: ${totals.completion_tokens} tok · kredit: ${Number(totals.credits).toFixed(5)}`);
for (const m of byModel) {
  line(`      ${m.model.padEnd(34)} ${String(m.calls).padStart(2)}x  ${Number(m.credits).toFixed(5)} kredit  (${m.prompt_tokens} prompt tok)`);
}
if (totals.calls > 0) ok('usage_log terisi');
else bad('usage_log kosong');

closeDb();
line(failures ? `\n\x1b[31m${failures} pemeriksaan gagal\x1b[0m\n` : '\n\x1b[32mSemua pemeriksaan lolos\x1b[0m\n');
process.exit(failures ? 1 : 0);
