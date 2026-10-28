#!/usr/bin/env bash
# Leak audit of the release images. Run on the Mac from anywhere:
#   bash scripts/audit/audit-images.sh
# Prints findings only; secret values are never printed.
set -u
cd "$(dirname "$0")/../.." || exit 1
IMAGES=(alacak-takip-api alacak-takip-web alacak-takip-migrate)
TOTAL_FAIL=0; TOTAL_WARN=0

docker info >/dev/null 2>&1 || { echo "Docker is not running. Start Docker Desktop first."; exit 1; }

T=$(mktemp -d); chmod 755 "$T"; mkdir -p "$T/s" "$T/id"
trap 'rm -rf "$T"' EXIT
cp scripts/audit/in-image.sh "$T/in.sh"

envval() { grep -E "^$2=" "$1" 2>/dev/null | head -1 | cut -d= -f2- | sed -E 's/^"//; s/"$//'; }
add_secret() { local v="$2"; if [ "${#v}" -lt 12 ]; then echo "  (skipped $1: shorter than 12 chars, too common to search)"; return; fi
  printf '%s\n' "$v" > "$T/s/$1"; printf '%s\n' "$v" >> "$T/all_secrets"; }
add_id() { local v="$2"; [ "${#v}" -ge 6 ] || return 0; printf '%s\n' "$v" > "$T/id/$1"; printf '%s\n' "$v" >> "$T/all_ids"; }

echo "Collecting values to search for (never printed):"
for f in .env packages/api/.env; do
  [ -f "$f" ] || continue
  tag=$(echo "$f" | tr '/.' '__')
  for k in ENCRYPTION_KEY BLIND_INDEX_KEY POSTGRES_PASSWORD MINIO_ROOT_PASSWORD ADMIN_PASSWORD ANTHROPIC_API_KEY SMTP_PASS TWILIO_AUTH_TOKEN; do
    v=$(envval "$f" "$k"); [ -n "$v" ] && add_secret "${k}${tag}" "$v"
  done
  jwt=$(envval "$f" JWT_ACCESS_PRIVATE_KEY); [ "${#jwt}" -gt 80 ] && add_secret "JWT_PRIVATE_KEY${tag}" "${jwt:40:30}"
done
remote=$(git config --get remote.origin.url 2>/dev/null | sed -E 's#\.git$##; s#.*[:/]([^/]+/[^/]+)$#\1#')
add_id git-remote "$remote"
add_id repo-folder-name "installment-receivables-tracking"
add_id mac-home-path "/Users/$(whoami)"
add_id mac-username "$(whoami)"
add_id git-email "$(git config user.email 2>/dev/null)"
echo "  $(ls "$T/s" | wc -l | tr -d ' ') secret values and $(ls "$T/id" | wc -l | tr -d ' ') identity strings will be searched"
chmod -R a+rX "$T"

for img in "${IMAGES[@]}"; do
  echo
  echo "================ ${img}:latest ================"
  if ! docker image inspect "${img}:latest" >/dev/null 2>&1; then echo "FAIL: image not found"; TOTAL_FAIL=$((TOTAL_FAIL+1)); continue; fi
  arch=$(docker image inspect "${img}:latest" --format '{{.Architecture}}')
  if [ "$arch" = "amd64" ]; then echo "PASS: architecture amd64"; else echo "WARN: architecture is $arch (the server needs amd64)"; TOTAL_WARN=$((TOTAL_WARN+1)); fi
  echo "INFO: env: $(docker image inspect "${img}:latest" --format '{{json .Config.Env}}')"
  labels=$(docker image inspect "${img}:latest" --format '{{json .Config.Labels}}')
  echo "INFO: labels: $labels"
  case "$labels" in *installment-receivables-tracking*) echo "WARN: labels contain your repo folder name (build with -p alacak-takip)"; TOTAL_WARN=$((TOTAL_WARN+1));; esac
  hist=$(docker history --no-trunc --format '{{.CreatedBy}}' "${img}:latest" 2>/dev/null)
  hits=$(printf '%s\n' "$hist" | grep -ciE 'PASSWORD|SECRET|PRIVATE|TOKEN|/Users/')
  if [ "$hits" -gt 0 ]; then echo "WARN: $hits build-history step(s) mention PASSWORD/SECRET/PRIVATE/TOKEN or /Users/ (check: docker history --no-trunc ${img}:latest)"; TOTAL_WARN=$((TOTAL_WARN+1)); else echo "PASS: build history has no secret-looking settings"; fi

  echo "-- scanning inside the image (can take a minute under emulation) --"
  out=$(docker run --rm --network none --user 0 --platform "linux/$arch" --entrypoint sh -v "$T:/audit:ro" "${img}:latest" /audit/in.sh 2>&1)
  printf '%s\n' "$out" | grep -v '^COUNTS '
  c=$(printf '%s\n' "$out" | grep '^COUNTS ' | tail -1)
  set -- $c
  TOTAL_FAIL=$((TOTAL_FAIL+${2:-1})); TOTAL_WARN=$((TOTAL_WARN+${3:-0}))
done

echo
echo "================ build metadata (provenance) ================"
for img in "${IMAGES[@]}"; do
  docker image inspect "${img}:latest" >/dev/null 2>&1 || continue
  small=$(docker save "${img}:latest" | tar -tvf - 2>/dev/null | awk '$5 < 65536 {print $NF}' | grep -E '^(index\.json|manifest\.json|blobs/sha256/)')
  if [ -z "$small" ]; then echo "WARN: could not read ${img} metadata"; TOTAL_WARN=$((TOTAL_WARN+1)); continue; fi
  n=$(docker save "${img}:latest" | tar -xOf - $small 2>/dev/null | grep -a -c -E 'attestation-manifest|in-toto|slsa\.dev/provenance|vcs:source')
  if [ "${n:-0}" -gt 0 ]; then echo "FAIL: ${img} carries build provenance (may include git URL); rebuild with BUILDX_NO_DEFAULT_ATTESTATIONS=1 BUILDX_GIT_INFO=0"; TOTAL_FAIL=$((TOTAL_FAIL+1)); else echo "PASS: ${img} has no provenance/attestation metadata"; fi
done

echo
echo "================ SUMMARY ================"
echo "FAIL: $TOTAL_FAIL   WARN: $TOTAL_WARN"
[ "$TOTAL_FAIL" -eq 0 ] && echo "No hard leaks found." || echo "Fix the FAIL lines before shipping."
