# syntax=docker/dockerfile:1.7
#
# Build from the MONOREPO ROOT, not this directory — the Next.js app
# imports @alacak-takip/shared and @alacak-takip/domain by workspace
# protocol, and needs both present alongside it:
#   docker build -f apps/web/Dockerfile -t alacak-takip-web .

FROM node:22-bookworm-slim AS base
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
# `next build` is memory-hungry — cap V8's heap so a build-host OOM shows up
# as a catchable "JavaScript heap out of memory" instead of a silent kernel
# kill. 2048 is a starting point; raise it if the build box has more to
# give and still trips this.
ENV NODE_OPTIONS="--max-old-space-size=2048"
RUN corepack enable && corepack prepare pnpm@10.19.0 --activate
WORKDIR /app

# ---------------------------------------------------------------------------
# deps — full install (incl. devDependencies — Next's build needs them) for
# @alacak-takip/web and its workspace dependency closure. All four
# workspace package.json files are copied (even packages/api's, which this
# image never uses) because `--frozen-lockfile` validates the lockfile
# against the whole workspace, not just the filtered subset.
# ---------------------------------------------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/api/package.json packages/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --filter @alacak-takip/web...

# ---------------------------------------------------------------------------
# build — @alacak-takip/shared/@alacak-takip/domain need no separate build
# step here: next.config.ts's transpilePackages already runs their raw .ts
# source through the same webpack pipeline as first-party code, exactly as
# it does in local dev, so plain `next build` handles them.
#
# NEXT_PUBLIC_* vars are inlined into the client bundle at build time, not
# read at container start — this build arg is how docker-compose.yml's
# build.args feeds it in before the bundle is produced.
# ---------------------------------------------------------------------------
FROM deps AS build
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
COPY tsconfig.json .
COPY packages/shared packages/shared
COPY packages/domain packages/domain
COPY apps/web apps/web
WORKDIR /app/apps/web
RUN pnpm run typecheck
RUN pnpm run build

# ---------------------------------------------------------------------------
# runner — output: "standalone" (next.config.ts) traces the actual runtime
# import graph and produces its own pruned node_modules inside
# .next/standalone, so nothing from the `deps`/`build` stages' node_modules
# is copied here at all.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production
RUN groupadd --system --gid 1001 webuser && useradd --system --uid 1001 --gid webuser webuser
WORKDIR /app

# .next/standalone's own layout already mirrors the monorepo path
# (apps/web/server.js relative to the workspace root it was traced from) —
# preserved here rather than flattened, so its internal relative requires
# still resolve.
COPY --from=build --chown=webuser:webuser /app/apps/web/.next/standalone ./
COPY --from=build --chown=webuser:webuser /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=webuser:webuser /app/apps/web/public ./apps/web/public

WORKDIR /app/apps/web
RUN find /app/apps/web/.next/server -name '*.js' -exec sed -i -E 's#//[#@] sourceMappingURL=[^[:space:]]*$##' {} +
USER webuser

ENV PORT=3000
ENV HOSTNAME=0.0.0.0
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/login').then((r) => process.exit(r.status < 500 ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
