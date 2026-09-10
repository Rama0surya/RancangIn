// Satu pintu keluar ke penyedia model.
//
// Perilaku gateway yang sudah diverifikasi langsung dan menentukan bentuk file ini:
//   sukses  -> HTTP 200 + content-type text/event-stream (SELALU SSE, walau stream
//              tidak diminta), jadi tidak ada jalur non-stream terpisah di sini.
//   gagal   -> HTTP non-200 + application/json berisi {error:{message,type,code}},
//              dengan status upstream disisipkan ke dalam pesan, misal
//              "[openai/gpt-5.4-mini] [429]: ... (reset after 5m)".

import { CFG } from '../config.js';
import { parseSseStream } from '../lib/sse.js';

export class ModelError extends Error {
  constructor(message, { status = 0, model = '', code = '', retryable = false, cooldownMs = 0 } = {}) {
    super(message);
    this.name = 'ModelError';
    this.status = status;
    this.model = model;
    this.code = code;
    this.retryable = retryable;
    this.cooldownMs = cooldownMs;
  }
}

/** Baca "(reset after 1m 46s)" dari pesan upstream jadi milidetik. */
function parseResetMs(text) {
  const m = /reset after\s+([^)]+)\)/i.exec(String(text || ''));
  if (!m) return 0;
  let total = 0;
  for (const [, num, unit] of m[1].matchAll(/(\d+)\s*([hms])/gi)) {
    const n = Number(num);
    total += unit.toLowerCase() === 'h' ? n * 3600000 : unit.toLowerCase() === 'm' ? n * 60000 : n * 1000;
  }
  return total;
}

/** Status upstream yang disisipkan gateway ke dalam pesan lebih jujur dari status luarnya. */
function innerStatus(text) {
  const m = /\[(\d{3})\]/.exec(String(text || ''));
  return m ? Number(m[1]) : 0;
}

function classify(status, message, model) {
  const upstream = innerStatus(message) || status;
  const reset = parseResetMs(message);

  // 401 hampir selalu berarti LLM_API_KEY salah — mencoba model lain tidak menolong.
  if (status === 401) {
    return new ModelError(`Kunci API ditolak gateway (401). Periksa LLM_API_KEY.`, {
      status, model, retryable: false
    });
  }
  // 400 dulu dianggap kesalahan kita sendiri sehingga rantai berhenti di situ.
  // Itu keliru dan terbukti di lapangan: seluruh varian -thinking dan -agentic di
  // provider kr/ membalas 400 REQUEST_BODY_INVALID untuk bentuk body APA PUN,
  // sementara varian biasanya menerima body yang sama persis. Jadi 400 sering
  // berarti "model ini yang bermasalah", bukan "permintaanmu cacat" — dan
  // menghentikan rantai membuat model cadangan yang sehat tidak pernah dicoba.
  //
  // Kalau permintaannya memang benar-benar cacat, semua kandidat akan 400 juga
  // dan errornya tetap sampai ke pengguna, hanya setelah beberapa percobaan.
  // Jeda dinginnya sengaja pendek supaya kasus itu tidak melumpuhkan aplikasi.
  if (status === 400 || upstream === 400) {
    return new ModelError(`Model "${model}" menolak bentuk permintaan (400). ${message.slice(0, 200)}`, {
      status, model, code: 'bad_request', retryable: true, cooldownMs: reset || 60000
    });
  }
  if (status === 404) {
    return new ModelError(`Model "${model}" tidak tersedia di gateway.`, {
      status, model, code: 'model_not_found', retryable: true,
      cooldownMs: 6 * 3600000 // katalog jarang berubah; jangan dicoba lagi tiap menit
    });
  }
  if (status === 402) {
    return new ModelError(`Saldo penyedia untuk "${model}" habis (402).`, {
      status, model, code: 'insufficient_balance', retryable: true,
      cooldownMs: reset || 30 * 60000
    });
  }
  if (status === 429) {
    return new ModelError(`Kuota "${model}" sedang penuh (429).`, {
      status, model, code: 'rate_limited', retryable: true, cooldownMs: reset || CFG.cooldownMs
    });
  }
  if (status === 403) {
    return new ModelError(`Akses ke "${model}" ditolak penyedia (403).`, {
      status, model, code: 'forbidden', retryable: true, cooldownMs: reset || CFG.cooldownMs
    });
  }
  if (status >= 500) {
    return new ModelError(`Gateway bermasalah untuk "${model}" (${status}).`, {
      status, model, retryable: true, cooldownMs: reset || 60000
    });
  }
  return new ModelError(`Panggilan "${model}" gagal (${status}): ${message}`, {
    status, model, retryable: true, cooldownMs: reset || CFG.cooldownMs
  });
}

function buildRequest({ model, system, messages, maxTokens, temperature }) {
  const isAnthropic = CFG.provider === 'anthropic';
  const body = isAnthropic
    ? {
        model,
        system: system || undefined,
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: true
      }
    : {
        model,
        messages: system ? [{ role: 'system', content: system }, ...messages] : messages,
        max_tokens: maxTokens,
        temperature,
        stream: true
      };

  return {
    url: isAnthropic ? `${CFG.baseUrl}/messages` : `${CFG.baseUrl}/chat/completions`,
    headers: isAnthropic
      ? { 'content-type': 'application/json', 'x-api-key': CFG.apiKey, 'anthropic-version': '2023-06-01' }
      : { 'content-type': 'application/json', authorization: `Bearer ${CFG.apiKey}` },
    body
  };
}

/** Ambil potongan teks dari satu event SSE, apa pun bentuk penyedianya. */
function readDelta(json) {
  const choice = json.choices?.[0];
  if (choice) {
    const d = choice.delta ?? {};
    return {
      text: typeof d.content === 'string' ? d.content : choice.message?.content ?? '',
      reasoning: typeof d.reasoning_content === 'string' ? d.reasoning_content : d.reasoning ?? '',
      finish: choice.finish_reason || ''
    };
  }
  // Bentuk Anthropic
  if (json.type === 'content_block_delta') {
    return { text: json.delta?.text ?? '', reasoning: json.delta?.thinking ?? '', finish: '' };
  }
  if (json.type === 'message_delta') {
    return { text: '', reasoning: '', finish: json.delta?.stop_reason || '' };
  }
  return { text: '', reasoning: '', finish: '' };
}

/**
 * Panggil satu model. Menghasilkan urutan event:
 *   { type: 'delta',     text }       potongan jawaban
 *   { type: 'reasoning', text }       jejak berpikir (model varian -thinking)
 *   { type: 'end', usage, finish }    selalu terakhir kalau tidak melempar
 *
 * Melempar ModelError untuk semua kegagalan; pemanggil (router) yang memutuskan
 * apakah pindah ke model cadangan.
 */
export async function* streamModel({
  model,
  system = '',
  messages,
  maxTokens = CFG.maxTokens,
  temperature = CFG.temperature,
  signal
}) {
  if (!CFG.apiKey) {
    throw new ModelError('LLM_API_KEY belum diisi di .env — tidak ada panggilan yang bisa dilakukan.', {
      model, retryable: false
    });
  }

  const { url, headers, body } = buildRequest({ model, system, messages, maxTokens, temperature });

  // Timeout milik kita sendiri, digabung dengan sinyal batal dari klien.
  const timeout = AbortSignal.timeout(CFG.requestTimeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: combined });
  } catch (err) {
    if (signal?.aborted) throw new ModelError('Dibatalkan', { model, retryable: false, code: 'aborted' });
    if (timeout.aborted) {
      throw new ModelError(`Model "${model}" tidak menjawab dalam ${Math.round(CFG.requestTimeoutMs / 1000)} detik.`, {
        model, retryable: true, cooldownMs: 60000, code: 'timeout'
      });
    }
    // Alamat gateway sengaja TIDAK disebut: ia alamat internal (saat ini sebuah
    // alamat Tailscale 100.x) dan pesan ini pernah sampai ke layar pengguna.
    // Alamat lengkapnya tetap terbaca admin lewat /api/health.
    throw new ModelError(`Tidak bisa menghubungi gateway model — ${err.message}`, {
      model, retryable: true, cooldownMs: 30000, code: 'network'
    });
  }

  if (!res.ok || !res.body) {
    const raw = await res.text().catch(() => '');
    let message = raw.slice(0, 600);
    try {
      const parsed = JSON.parse(raw);
      message = parsed?.error?.message || parsed?.message || message;
    } catch {
      /* bukan JSON, pakai teks mentah */
    }
    throw classify(res.status, message, model);
  }

  let usage = null;
  let finish = '';
  let sawText = false;

  for await (const json of parseSseStream(res.body)) {
    // Sebagian gateway menyisipkan error di tengah aliran, bukan lewat status HTTP.
    if (json.error) {
      const msg = json.error.message || 'Model mengembalikan error di tengah aliran';
      throw classify(innerStatus(msg) || 502, msg, model);
    }

    if (json.usage) usage = json.usage;

    const { text, reasoning, finish: fr } = readDelta(json);
    if (fr) finish = fr;
    if (reasoning) yield { type: 'reasoning', text: reasoning };
    if (text) {
      sawText = true;
      yield { type: 'delta', text };
    }
  }

  if (!sawText) {
    throw new ModelError(`Model "${model}" mengembalikan jawaban kosong.`, {
      model, retryable: true, cooldownMs: 15000, code: 'empty'
    });
  }

  yield { type: 'end', usage, finish };
}
