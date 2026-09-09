#!/usr/bin/env bash
#
# Mencadangkan seluruh data Rancang: plan, dokumen, fitur, task, akun, dan sesi.
# Semuanya ada di satu volume Docker bernama, jadi satu arsip sudah cukup.
#
#   ./deploy/backup.sh
#   BACKUP_DIR=/mnt/cadangan KEEP_DAYS=30 ./deploy/backup.sh
#
# ---------------------------------------------------------------------------
# Kenapa container DIHENTIKAN dulu
#
# SQLite di sini berjalan dengan WAL. Menyalin berkas basis data selagi ada
# penulisan menghasilkan salinan yang robek: rancang.db tertulis sebagian,
# rancang.db-wal tertangkap di titik yang berbeda, dan arsipnya baru ketahuan
# tidak bisa dibuka justru saat kamu paling membutuhkannya.
#
# Menghentikan container sebentar membuat Node menerima SIGTERM, menutup basis
# data dengan rapi, dan melakukan wal_checkpoint. Setelah itu isinya diam dan
# aman disalin. Berhentinya sekitar dua detik. Itu harga yang murah untuk
# cadangan yang benar-benar bisa dipulihkan.
# ---------------------------------------------------------------------------

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/rancang}"
KEEP_DAYS="${KEEP_DAYS:-14}"
CONTAINER="${RANCANG_CONTAINER:-rancang}"

say() { printf '  %s\n' "$*"; }

if ! docker compose version >/dev/null 2>&1; then
  echo "docker compose tidak tersedia." >&2
  exit 1
fi

# Nama volume dibaca dari container itu sendiri, bukan ditebak dari nama proyek —
# awalan nama proyek berubah kalau direktorinya diganti nama.
VOLUME="${RANCANG_VOLUME:-}"
if [ -z "$VOLUME" ]; then
  VOLUME="$(docker inspect "$CONTAINER" \
    --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' 2>/dev/null || true)"
fi
if [ -z "$VOLUME" ]; then
  echo "Volume data tidak ditemukan. Jalankan 'docker compose up -d' dulu," >&2
  echo "atau sebutkan sendiri: RANCANG_VOLUME=nama_volume $0" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="rancang-${STAMP}.tar.gz"

echo
say "volume  : $VOLUME"
say "tujuan  : $BACKUP_DIR/$ARCHIVE"

# Kalau container memang sedang mati, jangan dinyalakan setelah selesai.
WAS_RUNNING="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"

if [ "$WAS_RUNNING" = "true" ]; then
  say "menghentikan container sebentar supaya basis data tertutup rapi"
  docker compose stop app >/dev/null
fi

# Container sekali pakai: arsip dibuat dari dalam, jadi tidak perlu tahu di mana
# Docker menyimpan volume di host, dan tidak butuh akses root ke /var/lib/docker.
docker run --rm \
  -v "${VOLUME}:/data:ro" \
  -v "${BACKUP_DIR}:/keluar" \
  alpine:3 \
  tar czf "/keluar/${ARCHIVE}" -C /data . >/dev/null

if [ "$WAS_RUNNING" = "true" ]; then
  docker compose start app >/dev/null
  say "container dinyalakan lagi"
fi

SIZE="$(du -h "${BACKUP_DIR}/${ARCHIVE}" | cut -f1)"
say "selesai : ${ARCHIVE} (${SIZE})"

# Arsip lama dibuang, tapi hanya milik Rancang — pola namanya spesifik supaya
# berkas lain di direktori yang sama tidak ikut terhapus.
if [ "$KEEP_DAYS" -gt 0 ]; then
  HAPUS="$(find "$BACKUP_DIR" -maxdepth 1 -name 'rancang-*.tar.gz' -type f -mtime "+${KEEP_DAYS}" | wc -l)"
  if [ "$HAPUS" -gt 0 ]; then
    find "$BACKUP_DIR" -maxdepth 1 -name 'rancang-*.tar.gz' -type f -mtime "+${KEEP_DAYS}" -delete
    say "membuang ${HAPUS} arsip yang lebih tua dari ${KEEP_DAYS} hari"
  fi
fi

echo
say "Pulihkan dengan: ./deploy/restore.sh ${BACKUP_DIR}/${ARCHIVE}"
echo
