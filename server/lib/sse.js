// Server-Sent Events ke arah browser.
//
// Dua hal yang bikin SSE patah di produksi dan ditangani di sini:
//   1. Reverse proxy yang mem-buffer. Header X-Accel-Buffering: no mematikannya di
//      nginx; Content-Encoding: identity mencegah modul kompresi ikut menahan chunk.
//   2. Idle timeout. Heartbeat komentar (baris diawali ":") menjaga koneksi hidup
//      tanpa mengotori aliran event.

const HEARTBEAT_MS = 15000;

export function openSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, no-transform',
    Connection: 'keep-alive',
    'Content-Encoding': 'identity',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();

  let closed = false;
  const controller = new AbortController();

  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    controller.abort();
  };

  const timer = setInterval(() => {
    if (closed) return;
    try {
      res.write(': ping\n\n');
    } catch {
      finish();
    }
  }, HEARTBEAT_MS);
  timer.unref?.();

  req.on('close', finish);
  req.on('error', finish);
  res.on('close', finish);
  res.on('error', finish);

  return {
    /** Kirim satu event bernama. Mengembalikan false kalau koneksi sudah tutup. */
    emit(event, data) {
      if (closed) return false;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`);
        return true;
      } catch {
        finish();
        return false;
      }
    },
    /** Sinyal batal yang ikut mati saat klien menutup tab — diteruskan ke fetch ke model. */
    signal: controller.signal,
    get closed() {
      return closed;
    },
    close() {
      if (closed) {
        try {
          res.end();
        } catch {
          /* sudah tertutup */
        }
        return;
      }
      finish();
      try {
        res.end();
      } catch {
        /* sudah tertutup */
      }
    }
  };
}

/**
 * Pembaca aliran SSE dari sisi klien (dipakai untuk membaca balasan 9router).
 *
 * Gateway ini SELALU membalas SSE, bahkan ketika stream tidak diminta, jadi seluruh
 * pemanggilan model melewati parser ini. Menghasilkan objek JSON per event `data:`,
 * melewati `[DONE]` dan baris komentar.
 */
export async function* parseSseStream(body) {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });

    // Event dipisah baris kosong; dukung CRLF karena sebagian proxy menulis ulang.
    let idx;
    while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const rawEvent = buffer.slice(0, idx);
      buffer = buffer.slice(idx + buffer.slice(idx).match(/^\r?\n\r?\n/)[0].length);

      const dataLines = [];
      for (const line of rawEvent.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;

      const payload = dataLines.join('\n').trim();
      if (!payload || payload === '[DONE]') continue;

      try {
        yield JSON.parse(payload);
      } catch {
        /* fragmen bukan JSON, abaikan */
      }
    }
  }

  // Sebagian gateway menutup koneksi tanpa baris kosong penutup.
  const tail = buffer.trim();
  if (tail.startsWith('data:')) {
    const payload = tail.slice(5).trim();
    if (payload && payload !== '[DONE]') {
      try {
        yield JSON.parse(payload);
      } catch {
        /* abaikan */
      }
    }
  }
}
