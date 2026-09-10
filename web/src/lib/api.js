// Klien API. Dua jenis panggilan: JSON biasa, dan aliran SSE.
//
// EventSource tidak bisa POST, sedangkan menjalankan tahap dan chat butuh body.
// Jadi aliran POST dibaca manual dari ReadableStream lewat fetch.

export class ApiError extends Error {
  // Badan jawaban ikut dibawa, bukan cuma pesannya. /api/health sengaja membalas
  // 503 saat ada yang bermasalah — dan justru DI SITULAH isinya paling perlu
  // dibaca. Tanpa ini, halaman Setelan kehilangan seluruh keterangan persis
  // ketika keterangan itu dibutuhkan.
  constructor(message, status, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const HEADERS = {
  'content-type': 'application/json',
  // Penanda klien: dipakai server sebagai lapisan kedua penjaga CSRF.
  'x-rancang-client': 'web'
};

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: HEADERS,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    throw new ApiError('Server tidak merespons. Periksa koneksi lalu coba lagi.', 0);
  }

  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }

  if (!res.ok) throw new ApiError(data?.error || `Gagal (HTTP ${res.status})`, res.status, data);
  return data;
}

export const get = (path) => api('GET', path);
export const post = (path, body) => api('POST', path, body);
export const patch = (path, body) => api('PATCH', path, body);
export const put = (path, body) => api('PUT', path, body);
export const del = (path) => api('DELETE', path);

/* -------------------------------------------------------------------- SSE */

/** Pisahkan satu blok event SSE jadi { event, data }. */
function parseBlock(block) {
  let event = 'message';
  const dataLines = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}

/**
 * Jalankan endpoint SSE yang memakai POST.
 * `on` adalah peta nama event ke penangan. Mengembalikan fungsi pembatal.
 */
export function streamPost(path, body, on = {}) {
  const controller = new AbortController();

  (async () => {
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: HEADERS,
        credentials: 'same-origin',
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!res.ok || !res.body) {
        const raw = await res.text().catch(() => '');
        let message = `Gagal (HTTP ${res.status})`;
        try {
          message = JSON.parse(raw).error || message;
        } catch {
          /* biarkan pesan bawaan */
        }
        on.error?.({ message });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx;
        while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + buffer.slice(idx).match(/^\r?\n\r?\n/)[0].length);
          const parsed = parseBlock(block);
          if (parsed) on[parsed.event]?.(parsed.data);
        }
      }

      on.close?.();
    } catch (err) {
      if (controller.signal.aborted) return;
      on.error?.({ message: err.message || 'Aliran terputus' });
    }
  })();

  return () => controller.abort();
}

/**
 * Berlangganan endpoint SSE yang memakai GET. Memakai EventSource supaya
 * sambungan yang putus dipulihkan sendiri oleh peramban.
 */
export function subscribe(path, on = {}) {
  const source = new EventSource(path, { withCredentials: true });

  for (const [name, handler] of Object.entries(on)) {
    source.addEventListener(name, (e) => {
      // Dua kejadian berbeda memakai nama yang sama: `error` bawaan EventSource
      // (yang menyala tiap kali ia menyambung ulang, dan itu normal) dan event
      // `error` yang benar-benar dikirim server. Yang membedakan keduanya adalah
      // ada tidaknya data — kejadian bawaan tidak membawanya.
      //
      // Dulu handler bernama `error` dilewati sepenuhnya demi menghindari
      // kekeliruan itu, tapi akibatnya pesan gagal dari server tidak pernah
      // sampai ke layar sama sekali.
      if (name === 'error' && e?.data === undefined) return;

      try {
        handler(JSON.parse(e.data));
      } catch {
        /* abaikan payload rusak */
      }
    });
  }

  // Putusnya sambungan tidak diteruskan sebagai kegagalan: EventSource memang
  // menyambung ulang sendiri, dan itulah gunanya di sini.
  source.onerror = () => {};

  return () => source.close();
}

/* -------------------------------------------------------------------- tema */

const THEME_KEY = 'rancang:theme';

export function readTheme() {
  try {
    return localStorage.getItem(THEME_KEY) || 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* mode privat menolak penyimpanan; tampilan tetap benar untuk sesi ini */
  }
}
