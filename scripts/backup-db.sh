#!/usr/bin/env bash
# City Link PostgreSQL backup helper.
# Usage: DATABASE_URL=postgres://... ./scripts/backup-db.sh [outdir]
set -euo pipefail

OUT_DIR="${1:-./backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT_DIR"

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required." >&2
  exit 1
fi

FILE="$OUT_DIR/citylink-$STAMP.dump"
pg_dump --format=custom --no-owner --no-acl --dbname="$DATABASE_URL" --file="$FILE"
echo "Wrote $FILE"
echo "Restore with: pg_restore --clean --if-exists --no-owner --dbname=\$DATABASE_URL $FILE"
echo "Media: copy UPLOAD_DIR (default ./uploads or /data/uploads on Railway volume) separately."
