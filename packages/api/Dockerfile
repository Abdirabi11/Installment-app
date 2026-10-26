# syntax=docker/dockerfile:1.7
#
# Builds one image for both Node processes ARCHITECTURE.md §3 describes —
# "Two Node processes from the same image, different entrypoints." api
# serves HTTP/websockets and never runs jobs; worker runs BullMQ processors
# and never serves HTTP. docker-compose.yml runs this same image twice with
# different `command`s (dist/server.js vs dist/worker.js) rather than
# building two images that would only ever drift apart.
#
# Build from the MONOREPO ROOT, not this directory — it needs
# packages/domain and packages/shared alongside packages/api:
#   docker build -f packages/api/Dockerfile -t alacak-takip-api .

# ---------------------------------------------------------------------------
# base — shared by every stage below, pins the exact pnpm version the repo
# already pins (package.json's "packageManager").
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS base
# No TTY in a Docker build — without this, pnpm refuses destructive
# operations like `pnpm prune` (prod-deps stage) that would normally ask
# for interactive confirmation.
ENV CI=true
# openssl/ca-certificates: bookworm-slim ships libssl3 (Node needs it to run
# at all) but not the `openssl` CLI itself, which Prisma's engine-detection
# shells out to on some versions to pin the exact OpenSSL build it should
# fetch a query-engine binary for — without it, detection can silently guess
# wrong. ca-certificates so the `deps` stage's pnpm/prisma network fetches
# (postinstall scripts, engine downloads) can verify TLS.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
# Caps V8's heap rather than letting typecheck/esbuild get hard OOM-killed
# by the kernel on a memory-constrained build host — a catchable
# "JavaScript heap out of memory" beats a silent kill with no diagnostic.
# 2048 is a starting point, not tuned to a specific host; raise it if the
# build box actually has more to give and still trips this.
ENV NODE_OPTIONS="--max-old-space-size=2048"
RUN corepack enable && corepack prepare pnpm@10.19.0 --activate
WORKDIR /app

# ---------------------------------------------------------------------------
# deps — full install (incl. devDependencies) for exactly @alacak-takip/api
# and its workspace dependency closure (domain, shared). All four
# workspace package.json files are copied (even apps/web's, which this
# image never uses) because `--frozen-lockfile` validates the lockfile
# against the whole workspace, not just the filtered subset.
# ---------------------------------------------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/api/package.json packages/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --filter @alacak-takip/api...

# ---------------------------------------------------------------------------
# build — typecheck, generate the Prisma client, and bundle. Plain
# `tsc -p tsconfig.json` cannot produce a runnable artifact by itself:
# @alacak-takip/domain and @alacak-takip/shared both ship raw .ts as their
# package.json "main" (no build step of their own), which a `node
# dist/server.js` with no TypeScript loader could not import. esbuild
# (esbuild.config.js) bundles those two workspace packages' source directly
# into dist/server.js and dist/worker.js instead; every real npm dependency
# stays external and is required normally from the prod-deps stage's
# node_modules below.
# ---------------------------------------------------------------------------
FROM deps AS build
COPY tsconfig.json .
COPY packages/shared packages/shared
COPY packages/domain packages/domain
COPY packages/api packages/api
WORKDIR /app/packages/api
RUN pnpm exec prisma generate
RUN pnpm run typecheck
RUN pnpm run bundle

FROM deps AS migrate
WORKDIR /app/packages/api
COPY packages/api/prisma ./prisma
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# ---------------------------------------------------------------------------
# prod-deps — a second, separate install, so the runner stage's node_modules
# is its own tree rather than reusing `deps`'s. Prisma's client is generated
# again here (cheap — codegen only, no compilation) because the client
# generated in the `build` stage lives in `deps`'s node_modules, not this
# fresh one — and that generate step needs the `prisma` CLI, a
# devDependency, which `--prod` would exclude. So this installs WITH
# devDependencies first, generates, and only then prunes down to
# production — never `--prod` from the start — otherwise `prisma generate`
# fails outright (`ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL Command "prisma" not
# found`, exit 254 — the devDependencies-pruned tree never had a `prisma`
# binary to find).
# ---------------------------------------------------------------------------
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/api/package.json packages/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --filter @alacak-takip/api...
COPY packages/api/prisma packages/api/prisma
RUN pnpm --filter @alacak-takip/api exec prisma generate
# Not --filter'able like install — prune operates on whatever's already on
# disk, which the install above already scoped to @alacak-takip/api's
# dependency closure.
RUN pnpm prune --prod

# ---------------------------------------------------------------------------
# runner — the actual production image. No pnpm, no source, no
# devDependencies — just node, the pruned node_modules, the generated
# Prisma client, the bundled JS, and the Prisma schema (needed at runtime
# only so `docker compose exec api node -e "..."`-style ad hoc introspection
# has a schema to point at; actual migrations run through the separate
# `migrate` compose service, which targets the `migrate` stage above — this
# image has no Prisma CLI at all, see the root README).
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production
RUN groupadd --system --gid 1001 apiuser && useradd --system --uid 1001 --gid apiuser apiuser
WORKDIR /app

COPY --from=prod-deps --chown=apiuser:apiuser /app/node_modules ./node_modules
COPY --from=prod-deps --chown=apiuser:apiuser /app/packages/api/node_modules ./packages/api/node_modules
COPY --from=prod-deps --chown=apiuser:apiuser /app/packages/api/prisma ./packages/api/prisma
COPY --from=build --chown=apiuser:apiuser /app/packages/api/dist ./packages/api/dist
COPY --chown=apiuser:apiuser packages/api/package.json ./packages/api/package.json

WORKDIR /app/packages/api
RUN find /app -name "*.map" -not -path "*/node_modules/*" -delete
USER apiuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health/live').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Default entrypoint runs the API; docker-compose.yml's `worker` service
# overrides this same image's command to ["node", "dist/worker.js"] instead
# — the "different entrypoints" half of §3's two-process design.

CMD ["node", "dist/server.js"]
