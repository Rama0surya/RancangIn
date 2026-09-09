#!/usr/bin/env bash
#
# Memperbarui Rancang di server: ambil kode terbaru, cadangkan, bangun ulang,
# lalu tunggu sampai container benar-benar sehat.
#
#   ./deploy/update.sh
#
# Pencadangan dijalankan SEBELUM build, bukan sesudah. Alasannya: pembaruan bisa
# membawa migrasi basis data, dan migrasi tidak bisa dibatalkan. Cadangan yang
# diambil setelahnya sudah berisi skema baru dan tidak berguna untuk mundur.

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

CONTAINER="${RANCANG_CONTAINER:-rancang}"
say() { printf '  %s\n' "$*"; }

echo
say "== 1/4 mengambil kode terbaru =="
SEBELUM="$(git rev-parse --short HEAD)"
git pull --ff-only
SESUDAH="$(git rev-parse --short HEAD)"

if [ "$SEBELUM" = "$SESUDAH" ]; then
  say "sudah versi terbaru ($SESUDAH) — build tetap dijalankan supaya konsisten"
else
  say "$SEBELUM -> $SESUDAH"
  git --no-pager log --oneline "${SEBELUM}..${SESUDAH}" | head -20
fi

echo
say "== 2/4 mencadangkan data sebelum migrasi =="
"$DIR/deploy/backup.sh"

echo
say "== 3/4 membangun dan menyalakan =="
docker compose up -d --build

echo
say "== 4/4 menunggu container sehat =="
for i in $(seq 1 40); do
  STATUS="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
  if [ "$STATUS" = "healthy" ]; then
    say "sehat setelah ${i} kali periksa"
    echo
    docker compose logs --tail 15 app
    echo
    say "Selesai."
    echo
    exit 0
  fi
  if [ "$STATUS" = "unhealthy" ]; then
    break
  fi
  sleep 5
done

echo
say "Container BELUM sehat. Log 40 baris terakhir:"
echo
docker compose logs --tail 40 app
echo
say "Penyebab yang paling sering: gateway model tidak terjangkau dari dalam container."
say "Periksa dengan: docker compose exec app node scripts/preflight.mjs"
say "Kalau perlu mundur: ./deploy/restore.sh <arsip terakhir>, lalu git checkout ${SEBELUM}"
echo
exit 1
