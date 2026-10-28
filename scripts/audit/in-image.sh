#!/bin/sh
# Runs inside one image (as root, no network). Prints PASS/WARN/FAIL/INFO lines.
# Never prints secret values: secrets are matched from files under /audit/s.
FAIL=0
WARN=0
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }
warn() { echo "WARN: $1"; WARN=$((WARN+1)); }
pass() { echo "PASS: $1"; }
info() { echo "INFO: $1"; }

[ -d /app ] || { fail "/app not found in image"; echo "COUNTS $FAIL $WARN"; exit 0; }

# 1. What is shipped outside node_modules
n=$(find /app -path '*/node_modules' -prune -o -type f -print 2>/dev/null | wc -l)
info "$n files outside node_modules; by extension:"
find /app -path '*/node_modules' -prune -o -type f -print 2>/dev/null \
  | sed -E 's#.*/##; s#^[^.]*$#(none)#; s#.*\.##' | sort | uniq -c | sort -rn | head -15 | sed 's/^/        /'

# 2. Own source code (.ts/.tsx) outside node_modules or inside @alacak-takip packages
SRC=$(find /app -path '*/node_modules' -prune -o -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' -o -name '*.cts' \) -print 2>/dev/null)
WS=$(find /app -path '*node_modules*' -name '@alacak-takip' 2>/dev/null)
for d in $WS; do
  info "workspace entries in $d:"
  ls -l "$d" 2>/dev/null | sed 1d | sed 's/^/        /'
  SRC="$SRC
$(find -L "$d" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' -o -name '*.cts' \) 2>/dev/null)"
done
SRC=$(printf '%s\n' "$SRC" | grep -vE '\.d\.[mc]?ts$' | grep -vE '@alacak-takip/[^/]+/node_modules/' | grep -v '^$' | sort -u)
if [ -n "$SRC" ]; then
  fail "own TypeScript source shipped ($(printf '%s\n' "$SRC" | wc -l) files), first 15:"
  printf '%s\n' "$SRC" | head -15 | sed 's/^/        /'
else
  pass "no own .ts/.tsx source files"
fi

# 3. Source maps
MAPS=$(find /app -path '*/node_modules' -prune -o -name '*.map' -print 2>/dev/null)
for d in $WS; do MAPS="$MAPS
$(find -L "$d" -name '*.map' 2>/dev/null | grep -vE '@alacak-takip/[^/]+/node_modules/')"; done
MAPS=$(printf '%s\n' "$MAPS" | grep -v '^$')
if [ -n "$MAPS" ]; then fail "source maps shipped:"; printf '%s\n' "$MAPS" | head -10 | sed 's/^/        /'; else pass "no source maps"; fi
REFS=$(grep -rl --exclude-dir=node_modules 'sourceMappingURL=' /app 2>/dev/null | head -5)
if [ -n "$REFS" ]; then warn "files still reference a source map:"; printf '%s\n' "$REFS" | sed 's/^/        /'; else pass "no sourceMappingURL references"; fi

# 4. Docs, notes, env files, keys, tests, configs
DOCS=$(find /app -path '*/node_modules' -prune -o -type f \( -iname '*.md' -o -iname '*claude*' -o -iname '*architecture*' -o -name '.env*' -o -name '*.pem' -o -name '*.key' -o -iname 'production-seed*' -o -name '*.test.*' -o -name '*.spec.*' -o -name 'tsconfig*.json' -o -name 'esbuild.config.*' -o -name 'vitest.config.*' \) -print 2>/dev/null)
DOCS2=$(find /app -path '*/node_modules' -prune -o -type d \( -name '.git' -o -name '.history' -o -name 'src' -o -name 'test' -o -name 'scripts' \) -print 2>/dev/null)
if [ -n "$DOCS$DOCS2" ]; then warn "docs/config/test files or folders shipped:"; printf '%s\n%s\n' "$DOCS" "$DOCS2" | grep -v '^$' | head -15 | sed 's/^/        /'; else pass "no docs, notes, .env, keys, tests or build configs"; fi

# 5. Your real secret values anywhere in the image (node_modules included)
if [ -s /audit/all_secrets ]; then
  HITS=$(grep -rlF -f /audit/all_secrets /app 2>/dev/null)
  if [ -n "$HITS" ]; then
    for f in $HITS; do for s in /audit/s/*; do grep -qF -f "$s" "$f" 2>/dev/null && fail "secret $(basename "$s") found in $f"; done; done
  else pass "none of your secret values ($(ls /audit/s | wc -l) checked) appear in the image"; fi
fi

# 6. Identity: git remote, repo folder, Mac username/home, email
if [ -s /audit/all_ids ]; then
  HITS=$(grep -rlF --exclude-dir=node_modules -f /audit/all_ids /app 2>/dev/null)
  if [ -n "$HITS" ]; then
    for f in $HITS; do for s in /audit/id/*; do grep -qF -f "$s" "$f" 2>/dev/null && warn "identity '$(basename "$s")' found in $f"; done; done
  else pass "no git remote, repo name, Mac username/home path or email ($(ls /audit/id | wc -l) checked)"; fi
fi

# 7. Mentions of "claude" in your shipped code (the AI feature's default model name is expected)
CL=$(grep -rIoiE --exclude-dir=node_modules 'claude[a-z0-9._-]*' /app 2>/dev/null | sed 's#^[^:]*:##' | sort | uniq -c | sort -rn | head -8)
if [ -n "$CL" ]; then info "'claude' strings in shipped code (count  text):"; printf '%s\n' "$CL" | sed 's/^/        /'; else pass "no 'claude' strings in shipped code"; fi

# 8. How readable the shipped code is
for f in /app/packages/api/dist/*.js; do
  [ -f "$f" ] && info "$(basename "$f"): $(wc -c <"$f") bytes in $(wc -l <"$f") lines (minified = very few lines)"
done
if [ -d /app/apps/web/.next/server ]; then
  STATS=$(find /app/apps/web/.next/server -name '*.js' 2>/dev/null | head -400 | xargs cat 2>/dev/null | awk '{n++; c+=length($0)} END {printf "%d %d", n, (n ? c/n : 0)}')
  set -- $STATS
  info "web server JS: $1 lines, average $2 chars per line"
  if [ "${2:-0}" -lt 150 ]; then warn "web server code looks unminified (readable)"; else pass "web server code is minified"; fi
  CM=$(find /app/apps/web/.next/server -name '*.js' 2>/dev/null | xargs grep -hcE '^[[:space:]]*//' 2>/dev/null | awk '{s+=$1} END {print s+0}')
  info "comment lines in web server JS: $CM"
fi

echo "COUNTS $FAIL $WARN"
