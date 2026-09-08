// Router pola sederhana. Tanpa framework: cukup pencocokan segmen path.
// Segmen berawalan ":" jadi parameter. Metode yang tidak cocok dilaporkan
// terpisah supaya bisa dijawab 405, bukan 404 yang menyesatkan.

export function createRouter() {
  const routes = [];

  const add = (method, pattern, handler) => {
    routes.push({ method, parts: pattern.split('/').filter(Boolean), handler });
    return api;
  };

  const api = {
    get: (p, h) => add('GET', p, h),
    post: (p, h) => add('POST', p, h),
    put: (p, h) => add('PUT', p, h),
    patch: (p, h) => add('PATCH', p, h),
    del: (p, h) => add('DELETE', p, h),

    match(method, pathname) {
      const segs = pathname.split('/').filter(Boolean).map(decodeURIComponent);
      let methodMismatch = false;

      for (const r of routes) {
        if (r.parts.length !== segs.length) continue;

        const params = {};
        let ok = true;
        for (let i = 0; i < r.parts.length; i++) {
          const part = r.parts[i];
          if (part.startsWith(':')) params[part.slice(1)] = segs[i];
          else if (part !== segs[i]) { ok = false; break; }
        }
        if (!ok) continue;

        if (r.method !== method) { methodMismatch = true; continue; }
        return { handler: r.handler, params };
      }

      return methodMismatch ? { methodMismatch: true } : null;
    },

    get size() { return routes.length; }
  };

  return api;
}
