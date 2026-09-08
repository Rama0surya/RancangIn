#!/usr/bin/env node
// Pemeriksaan kualitas antarmuka.
//
//   node scripts/ui-check.mjs                     hanya kontras warna (tanpa jaringan)
//   BASE_URL=http://127.0.0.1:8710 \
//   UI_EMAIL=… UI_PASSWORD=… node scripts/ui-check.mjs   ditambah sapuan halaman di Chrome
//
// Token warna DIBACA dari web/src/index.css, bukan disalin ke sini, supaya
// pemeriksaan ini tidak pernah menilai palet yang sudah tidak dipakai.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS = path.join(ROOT, 'web', 'src', 'index.css');

let fail = 0;
const ok = (m) => console.log(`  \x1b[32mok\x1b[0m    ${m}`);
const bad = (m) => {
  fail++;
  console.log(`  \x1b[31mGAGAL\x1b[0m ${m}`);
};
const head = (m) => console.log(`\n\x1b[1m${m}\x1b[0m`);

/* ------------------------------------------------------ baca token warna */

/** Ambil blok deklarasi custom property pertama yang cocok dengan sebuah selektor. */
function readTokens(css, selector) {
  const at = css.indexOf(selector);
  if (at === -1) return null;
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  const out = {};
  for (const [, name, value] of css.slice(open, close).matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    out[name] = value;
  }
  return Object.keys(out).length ? out : null;
}

const css = fs.readFileSync(CSS, 'utf8');
const light = readTokens(css, ':root {');
const dark = readTokens(css, ':root[data-theme="dark"]');

if (!light || !dark) {
  console.error('Tidak bisa membaca token warna dari web/src/index.css');
  process.exit(1);
}

/* ------------------------------------------------------------- kontras */

const srgb = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => srgb(c / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const ratio = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// [warna depan, latar, ambang, keterangan]
// 4.5:1 teks biasa (WCAG AA 1.4.3); 3:1 teks besar dan batas kontrol (1.4.11).
const PAIRS = [
  ['ink', 'surface', 4.5, 'teks utama di kartu'],
  ['ink', 'bg', 4.5, 'teks utama di halaman'],
  ['muted', 'surface', 4.5, 'teks sekunder'],
  ['muted', 'raised', 4.5, 'teks sekunder di panel'],
  ['faint', 'surface', 3.0, 'keterangan kecil'],
  ['on-accent', 'accent', 4.5, 'teks pada tombol utama'],
  ['accent', 'surface', 4.5, 'tautan dan penekanan'],
  ['ok', 'surface', 4.5, 'status selesai'],
  ['info', 'surface', 4.5, 'status dikerjakan'],
  ['warn', 'surface', 4.5, 'peringatan'],
  ['bad', 'surface', 4.5, 'status gagal'],
  ['accent', 'accent-soft', 4.5, 'chip saran jawaban terpilih'],
  ['line-strong', 'surface', 3.0, 'batas kolom isian'],
  ['line-strong', 'bg', 3.0, 'batas kolom isian di halaman']
];

for (const [name, tokens] of [
  ['kontras tema terang', light],
  ['kontras tema gelap', dark]
]) {
  head(name);
  for (const [fg, bg, min, label] of PAIRS) {
    if (!tokens[fg] || !tokens[bg]) {
      bad(`token hilang: ${fg} atau ${bg}`);
      continue;
    }
    const r = ratio(tokens[fg], tokens[bg]);
    const line = `${(fg + ' / ' + bg).padEnd(22)} ${r.toFixed(2).padStart(5)}:1  (min ${min})  ${label}`;
    r >= min ? ok(line) : bad(line);
  }
}

/* -------------------------------------------------- sapuan halaman (opsional) */

const BASE = process.env.BASE_URL;

if (!BASE) {
  console.log('\n  \x1b[2mBASE_URL tidak diisi — sapuan halaman dilewati.\x1b[0m');
} else {
  head('sapuan halaman');
  const { sweep } = await import('./lib/sweep.mjs').catch(() => ({ sweep: null }));
  if (!sweep) {
    console.log('  \x1b[2mscripts/lib/sweep.mjs tidak ada — sapuan dilewati.\x1b[0m');
  } else {
    const results = await sweep({
      base: BASE.replace(/\/+$/, ''),
      email: process.env.UI_EMAIL,
      password: process.env.UI_PASSWORD
    });
    for (const r of results) (r.problems.length ? bad(`${r.name} — ${r.problems.join(' | ')}`) : ok(r.name));
  }
}

console.log(fail ? `\n\x1b[31m${fail} pemeriksaan gagal\x1b[0m\n` : '\n\x1b[32mSemua pemeriksaan antarmuka lolos\x1b[0m\n');
process.exit(fail ? 1 : 0);
