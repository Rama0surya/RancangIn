// Ekstraksi JSON yang toleran.
//
// Alasannya konkret: gateway 9router MENGABAIKAN response_format:"json_object" untuk
// model kr/*, dan membalas JSON yang dibungkus fenced markdown. JSON.parse mentah atas
// balasan model akan gagal secara acak. Semua parsing JSON hasil model lewat sini.

const BACKSLASH = String.fromCharCode(92);

/** Ambil potongan seimbang mulai dari kurung pembuka di posisi `from`. */
function sliceBalanced(s, from) {
  const open = s[from];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let esc = false;

  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === BACKSLASH) esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return s.slice(from, i + 1);
  }
  // Tidak seimbang: kemungkinan jawaban terpotong karena max_tokens.
  return null;
}

/** Tutup paksa kurung yang menggantung supaya jawaban terpotong tetap terpakai sebagian. */
function repairTruncated(s) {
  const stack = [];
  let inStr = false;
  let esc = false;

  for (const c of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (c === BACKSLASH) esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c);
    else if (c === '}' || c === ']') stack.pop();
  }

  let out = s;
  if (inStr) out += '"';
  out = out.replace(/,\s*$/, '');
  while (stack.length) out += stack.pop() === '{' ? '}' : ']';
  return out;
}

const stripFences = (s) =>
  s
    .replace(/^﻿/, '')
    .replace(/^\s*```(?:json|JSON|js|javascript)?\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .trim();

const dropTrailingCommas = (s) => s.replace(/,(\s*[}\]])/g, '$1');

function attempt(raw) {
  if (!raw) return undefined;
  for (const candidate of [raw, dropTrailingCommas(raw), dropTrailingCommas(repairTruncated(raw))]) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* coba varian berikutnya */
    }
  }
  return undefined;
}

/**
 * Kembalikan nilai JSON pertama yang bisa dibaca dari teks bebas.
 * Melempar Error kalau tidak ada yang bisa diselamatkan.
 */
export function extractJson(text) {
  const cleaned = stripFences(String(text ?? ''));

  const direct = attempt(cleaned);
  if (direct !== undefined) return direct;

  // Cari kurung pembuka pertama, lalu kandidat berikutnya kalau yang ini gagal.
  for (let i = 0; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (c !== '{' && c !== '[') continue;
    const parsed = attempt(sliceBalanced(cleaned, i) ?? cleaned.slice(i));
    if (parsed !== undefined) return parsed;
  }

  const preview = cleaned.slice(0, 200).replace(/\s+/g, ' ');
  throw new Error(`Model tidak mengembalikan JSON yang bisa dibaca. Awal jawaban: "${preview}"`);
}

/** Varian yang memaksa hasil berupa array — model kadang membungkusnya dalam objek. */
export function extractJsonArray(text, ...keys) {
  const value = extractJson(text);
  if (Array.isArray(value)) return value;

  if (value && typeof value === 'object') {
    for (const k of [...keys, 'items', 'data', 'result', 'results', 'list']) {
      if (Array.isArray(value[k])) return value[k];
    }
    const firstArray = Object.values(value).find(Array.isArray);
    if (firstArray) return firstArray;
  }

  throw new Error('Model mengembalikan JSON, tapi bukan daftar seperti yang diminta.');
}
