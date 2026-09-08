# syntax=docker/dockerfile:1

# ---------------------------------------------------------------- tahap build
# npm hanya dipakai untuk membangun frontend. Server sama sekali tidak punya
# dependensi npm, jadi seluruh node_modules berhenti di tahap ini dan tidak
# ikut ke image akhir.
FROM node:24-alpine AS web

WORKDIR /build/web

# Manifest disalin lebih dulu supaya lapisan npm ci bisa dipakai ulang selama
# daftar dependensinya tidak berubah.
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY web/ ./
RUN npm run build

# -------------------------------------------------------------- tahap runtime
# node:24 wajib: node:sqlite masih butuh flag --experimental-sqlite di Node 22
# dan baru tersedia tanpa flag mulai Node 24.
FROM node:24-alpine AS runtime

# tzdata supaya TZ=Asia/Jakarta benar-benar berlaku di dalam container.
RUN apk add --no-cache tzdata

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8710 \
    DATA_DIR=/app/data \
    TZ=Asia/Jakarta

WORKDIR /app

COPY package.json ./
COPY server/ ./server/
COPY cli/ ./cli/
COPY scripts/ ./scripts/
COPY --from=web /build/web/dist ./web/dist

# Dibuat dan dimiliki node sejak di image: volume bernama mewarisi kepemilikan
# ini saat pertama dibuat, jadi proses non-root tetap bisa menulis.
RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 8710
VOLUME ["/app/data"]

# Memakai node, bukan wget/curl, supaya tidak bergantung pada paket tambahan.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8710)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Tanpa init, SIGTERM tidak sampai ke proses Node dan WAL tidak sempat
# di-checkpoint. docker-compose.yml menyalakan init: true untuk itu.
CMD ["node", "server/index.js"]
