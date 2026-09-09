#!/usr/bin/env bash
#
# Memulihkan data Rancang dari arsip yang dibuat deploy/backup.sh.
#
#   ./deploy/restore.sh /var/backups/rancang/rancang-20260909-101500.tar.gz
#
# Ini MENIMPA seluruh isi volume data: plan, dokumen, task, dan akun yang ada
# sekarang hilang, diganti isi arsip. Karena itu ia meminta konfirmasi yang harus
# diketik, dan membuat cadangan pengaman lebih dulu — supaya salah pilih arsip
# masih bisa dibatalkan.

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

ARCHIVE="${1:-}"
CONTAINER="${RANCANG_CONTAINER:-rancang}"

say() { printf '  %s\n' "$*"; }

if [ -z "$ARCHIVE" ]; then
  echo "Pakai: $0 <berkas-arsip.tar.gz>" >&2
  exit 1
fi
if [ ! -f "$ARCHIVE" ]; then
  echo "Arsip tidak ditemukan: $ARCHIVE" >&2
  exit 1
fi

ARCHIVE="$(cd "$(dirname "$ARCHIVE")" && pwd)/$(basename "$ARCHIVE")"

VOLUME="${RANCANG_VOLUME:-}"
if [ -z "$VOLUME" ]; then
  VOLUME="$(docker inspect "$CONTAINER" \
    --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' 2>/dev/null || true)"
fi
if [ -z "$VOLUME" ]; then
  echo "Volume data tidak ditemukan. Jalankan 'docker compose up -d' dulu," >&2
  echo "atau sebutkan sendiri: RANCANG_VOLUME=nama_volume $0 $ARCHIVE" >&2
  exit 1
fi

# Isi arsip diperiksa dulu: memulihkan arsip yang ternyata bukan milik Rancang
# akan mengosongkan volume tanpa memberi apa pun sebagai gantinya.
if ! tar tzf "$ARCHIVE" | grep -q 'rancang\.db'; then
  echo "Arsip ini tidak berisi rancang.db — dihentikan sebelum menimpa apa pun." >&2
  exit 1
fi

echo
say "arsip   : $ARCHIVE"
say "volume  : $VOLUME  (SELURUH ISINYA AKAN DIGANTI)"
echo
printf '  Ketik PULIHKAN untuk melanjutkan: '
read -r JAWAB
if [ "$JAWAB" != "PULIHKAN" ]; then
  say "dibatalkan, tidak ada yang diubah"
  exit 1
fi

say "menghentikan container"
docker compose stop app >/dev/null 2>&1 || true

# Jaring pengaman: kalau arsipnya ternyata salah, keadaan sekarang masih ada.
SEBELUM="/tmp/rancang-sebelum-pulih-$(date +%Y%m%d-%H%M%S).tar.gz"
docker run --rm -v "${VOLUME}:/data:ro" -v /tmp:/keluar alpine:3 \
  tar czf "/keluar/$(basename "$SEBELUM")" -C /data . >/dev/null
say "keadaan sekarang disimpan dulu di $SEBELUM"

docker run --rm \
  -v "${VOLUME}:/data" \
  -v "$(dirname "$ARCHIVE"):/masuk:ro" \
  alpine:3 \
  sh -c "rm -rf /data/* /data/.[!.]* 2>/dev/null; tar xzf /masuk/$(basename "$ARCHIVE") -C /data" >/dev/null

say "isi arsip dipasang"
docker compose start app >/dev/null
say "container dinyalakan"

echo
say "Periksa: docker compose logs -f app"
say "Kalau ternyata salah arsip, kembalikan dengan: $0 $SEBELUM"
echo
