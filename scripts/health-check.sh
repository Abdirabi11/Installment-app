#!/usr/bin/env bash
# Monorepo health check — install, typecheck every package, run every test
# suite, and verify the database matches the Prisma schema and migrations.
#
# Unlike a plain `set -e` script, every step runs even if an earlier one
# fails, so one run shows the whole picture; the exit code is non-zero if
# any step failed. Suitable as a local pre-push check or a CI job.
#
# Needs: packages/api/.env with a reachable DATABASE_URL (the api suites and
# the Prisma checks run against a real Postgres), Redis at REDIS_URL, and an
# S3-compatible store at S3_ENDPOINT (MinIO — the document-upload suite
# stores and reads back real objects; it creates S3_BUCKET if missing).
#
# Usage: ./scripts/health-check.sh   (from anywhere; it cds to the repo root)
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$REPO_ROOT"

LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/health-check.XXXXXX")"
declare -a RESULTS=()
FAILED=0

# run <label> <command...> — runs in a subshell, captures output to a log,
# records PASS/FAIL and prints a one-line result (plus the log tail on failure).
run() {
  local label="$1"
  shift
  local log="$LOG_DIR/$(echo "$label" | tr -c 'A-Za-z0-9' '_').log"
  printf '▶ %-44s ' "$label"
  if ( "$@" ) >"$log" 2>&1; then
    echo "PASS"
    RESULTS+=("PASS  $label")
  else
    echo "FAIL  (log: $log)"
    tail -n 25 "$log" | sed 's/^/    │ /'
    RESULTS+=("FAIL  $label")
    FAILED=1
  fi
}

# ── 1. Dependencies ─────────────────────────────────────────────────────────
# --frozen-lockfile: a health check must never rewrite pnpm-lock.yaml.
run "pnpm install (frozen lockfile)" pnpm install --frozen-lockfile

# ── 2. Types — every package, tests included (tsconfig.typecheck.json) ─────
run "typecheck: shared" pnpm --filter @alacak-takip/shared run typecheck
run "typecheck: domain (src + tests)" pnpm --filter @alacak-takip/domain run typecheck
run "typecheck: api (src + tests)" pnpm --filter @alacak-takip/api run typecheck
run "typecheck: web" pnpm --filter @alacak-takip/web run typecheck

# ── 3. Tests ────────────────────────────────────────────────────────────────
run "tests: domain" pnpm --filter @alacak-takip/domain exec vitest run
run "tests: api (live Postgres + Redis)" pnpm --filter @alacak-takip/api exec vitest run

# ── 4. Database schema ──────────────────────────────────────────────────────
# validate: schema.prisma is well-formed.
# migrate status: every migration file is applied and none are unknown.
# migrate diff (DB → schema, --exit-code): the live database structurally
#   equals schema.prisma — catches hand-made changes that `status` can't see.
run "prisma validate" pnpm --filter @alacak-takip/api exec prisma validate
run "prisma migrate status" pnpm --filter @alacak-takip/api exec prisma migrate status
run "prisma drift (database vs schema)" pnpm --filter @alacak-takip/api exec prisma migrate diff \
  --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code

echo
echo "════════ Summary ════════"
printf '%s\n' "${RESULTS[@]}"
if [[ $FAILED -eq 0 ]]; then
  echo "All checks passed."
  rm -rf "$LOG_DIR"
else
  echo "Some checks failed — logs in $LOG_DIR"
fi
exit $FAILED
