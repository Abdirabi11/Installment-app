#!/usr/bin/env bash
# Database backup — ARCHITECTURE.md §3's runtime topology (Postgres is the
# one durable store everything else derives from; the ledger, in
# particular, is the source of truth — §16).
#
# Runs pg_dump inside the running `postgres` compose service (never against
# a host-installed pg_dump, which could be a different major version than
# the server), compresses the output, and writes it to backups/ with a
# timestamped filename. Intended for cron — add a line like:
#   0 2 * * * cd /path/to/alacak-takip && ./scripts/backup.sh >> backups/backup.log 2>&1
#
# Usage: ./scripts/backup.sh   (run from the repo root, where docker-compose.yml and .env live)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$REPO_ROOT"

if [[ ! -f .env ]]; then
  echo "backup.sh: .env not found in $REPO_ROOT — copy .env.example first" >&2
  exit 1
fi

# shellcheck disable=SC1091
set -a && source .env && set +a

: "${POSTGRES_USER:?POSTGRES_USER must be set in .env}"
: "${POSTGRES_DB:?POSTGRES_DB must be set in .env}"

BACKUP_DIR="$REPO_ROOT/backups"
mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$BACKUP_DIR/${POSTGRES_DB}-${TIMESTAMP}.sql.gz"

echo "backup.sh: dumping ${POSTGRES_DB} from the postgres service..."

# -T: no pseudo-TTY — this runs unattended (cron), and a TTY would garble
# the piped binary/text stream. --format=plain (pg_dump's default) piped
# straight through gzip, rather than pg_dump's own -Fc, keeps this
# restorable with a plain `gunzip | psql` and no extra tooling.
docker compose exec -T postgres \
  pg_dump -U "$POSTGRES_USER" --no-owner --no-privileges "$POSTGRES_DB" \
  | gzip > "$OUT_FILE"

echo "backup.sh: wrote $OUT_FILE ($(du -h "$OUT_FILE" | cut -f1))"
