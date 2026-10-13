# Alacak Takip — Taksitli Alacak Takip Modülü

Installment receivables / debt-collection system. Full architecture, domain
model, and invariants are in [`ARCHITECTURE.md`](./ARCHITECTURE.md) — read
that first for *why* things are built this way. This file covers *how to
run it*, locally and in production.

## Monorepo layout

pnpm workspace, four packages:

- `packages/shared` — Zod schemas, inferred types, the `Money` value object. Zero runtime deps beyond zod.
- `packages/domain` — pure business logic (`allocate()`, `generateSchedule()`, risk scoring, state transitions). No I/O, no Prisma, no Express.
- `packages/api` — Express + Socket.IO API (`server.ts`) and the BullMQ job processors (`worker.ts`) — two entrypoints, one codebase.
- `apps/web` — Next.js frontend.

## Local development

Prerequisites: Node ≥22, pnpm 10.19 (`corepack enable` picks up the pinned version automatically), and a local Postgres + Redis + MinIO (or point `packages/api/.env` at hosted equivalents).

```bash
pnpm install
cp packages/api/.env.example packages/api/.env   # fill in real secrets
pnpm --filter @alacak-takip/api prisma:generate
pnpm --filter @alacak-takip/api prisma:migrate     # dev-mode migrations
pnpm dev                                           # API :3000 + BullMQ worker + web :3001
```

`pnpm dev` runs three processes in one terminal, each line prefixed with its name (`dev:api`, `dev:worker`, `dev:web`); Ctrl-C stops all three. Any one of them alone: `pnpm dev:api`, `pnpm dev:worker`, `pnpm dev:web`.

The **worker** is not optional: report exports, notifications, risk recalculation, promise evaluation, aging tasks, webhooks and the nightly sweeps all run there. With only the API up, an export is accepted (202) but never generated, and no `export:ready` notification arrives.

The API and the worker reach MinIO with `S3_ACCESS_KEY` / `S3_SECRET_KEY` from `packages/api/.env`. If MinIO runs from `docker-compose.yml`, those must equal the root `.env`'s `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` (that is what the container was started with); otherwise every upload fails with `InvalidAccessKeyId` — exports and document uploads alike.

Run a package's tests with `pnpm --filter <name> test` (e.g. `@alacak-takip/domain`, `@alacak-takip/api`).

## Go-live: Docker production stack

The stack is `docker-compose.yml` + a `Caddyfile`, matching ARCHITECTURE.md
§3's runtime topology: **Caddy** (TLS) in front of the **api** (HTTP +
Socket.IO) and **web** (Next.js) services, with **worker** running the
*same image* as `api` on a different entrypoint (BullMQ processors, never
HTTP), and **postgres** / **redis** / **minio** as the infrastructure tier.

### 1. Prerequisites

A host with Docker Engine and the Compose plugin installed. Nothing else —
pnpm/Node are only needed inside the build stages, which the Dockerfiles
handle themselves.

### 2. Configure

```bash
cp .env.example .env
```

Open `.env` and fill in every value — it has inline instructions for
generating the JWT keypair and the two encryption keys (`openssl` one-
liners), and for what `DOMAIN`/`CORS_ORIGIN`/`NEXT_PUBLIC_API_URL` need to
agree on. **Nothing in `.env.example` is a safe default** — it's placeholder
values only.

### 3. Build and start

```bash
docker compose up -d --build
```

This builds `packages/api/Dockerfile` once and runs it twice (`api` and
`worker`, different `command`s), builds `apps/web/Dockerfile`, and starts
Postgres/Redis/MinIO plus Caddy in front of everything. `minio-init` runs
once automatically to create the S3 bucket, then exits — a normal, expected
"exited (0)" in `docker compose ps`.

Check everything came up healthy:

```bash
docker compose ps
```

### 4. Run the database migrations

The `api`/`worker` runtime images deliberately have no Prisma CLI (it's a
devDependency, pruned from production — see `packages/api/Dockerfile`'s
`prod-deps` stage), so migrations run through a dedicated one-shot service
instead, built from the same Dockerfile's `build` stage:

```bash
docker compose run --rm migrate
```

This applies every pending migration in `packages/api/prisma/migrations`
(`prisma migrate deploy` — never `migrate dev`, which can prompt or
generate new migrations; not what a production run should ever do). Run it
again after every deploy that adds a migration; it's a no-op otherwise.

### 5. Verify

```bash
curl -sk https://<your-domain>/api/health/live
curl -sk https://<your-domain>/api/health/ready   # checks the DB connection too
```

and open `https://<your-domain>/login` in a browser.

### First admin user

```bash
docker compose run --rm seed
```

Provisions the first `SYSTEM_ADMIN` user from `.env`'s `ADMIN_EMAIL` /
`ADMIN_PASSWORD`, hashed with the same Argon2id implementation the login
path verifies against (`packages/api/src/security/password.ts`) —
`packages/api/scripts/seed-admin.ts`. Safe to rerun: rerunning with a new
`ADMIN_PASSWORD` rotates that one account's credential rather than creating
a duplicate, and it writes a normal audit-log row for the create/rotate
(`userId: null` — no operator is authenticated yet at bootstrap time). If
`ADMIN_EMAIL` happens to already belong to a non-`SYSTEM_ADMIN` user, it
refuses to touch that row rather than silently promoting a stranger's
account — fix the email collision by hand if that happens.

Every other user (agents, branch managers, accounting, etc.) still goes
through the normal in-app user-management flow once the first admin can log
in — this script exists only to break the bootstrap chicken-and-egg
problem.

### Production bootstrap: branches and first staff

```bash
cp production-seed.example.json production-seed.json   # then edit: real branches, names, emails
docker compose run --rm seed-production                 # dry run: validates, prints the plan, writes nothing
docker compose run --rm seed-production --config /seed/production-seed.json --apply
```

`packages/api/scripts/seed-production.ts` creates the branches and staff
accounts listed in `production-seed.json` (gitignored and dockerignored — it
names real people; mounted read-only at run time) and nothing else: no
customers, files or installments, and it refuses a database that already has
any. A user's optional `"password"` in the config is used as given (at
least 12 characters); without one a random temporary password is generated.
Either way it is Argon2id-hashed and the account has `mustChangePassword`,
so each person signs in with it and must then choose their own. The
`--apply` run prints the credentials once as a Markdown table. Placeholder
email domains (`example.com`, `*.test`) are accepted and flagged in the output. ACCOUNTING, GENERAL_MANAGER and SYSTEM_ADMIN enrol 2FA at
first login. Rerunnable: existing branches and users are left untouched, and
a config that disagrees with an existing account (role, branch) is refused.
Sensitive permissions (cancel collection, refund, …) are granted afterwards
by the SYSTEM_ADMIN in the app, behind the usual 2FA step-up. Locally:
`pnpm --filter @alacak-takip/api seed:production --config ../../production-seed.json [--apply]`.

## Backups

```bash
./scripts/backup.sh
```

Dumps the `postgres` service via `pg_dump`, gzips it, and writes
`backups/<db-name>-<timestamp>.sql.gz` (created if it doesn't exist;
gitignored). Run from the repo root — it reads `.env` for the DB
credentials. Wire it into cron for real scheduling, e.g.:

```
0 2 * * * cd /path/to/alacak-takip && ./scripts/backup.sh >> backups/backup.log 2>&1
```

**Restoring** a backup:

```bash
gunzip -c backups/<file>.sql.gz | docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
```

This is a logical (`pg_dump`) backup strategy — fine for the data volumes
this system runs at, but it is not point-in-time recovery. See "Production
Backup SOP" below before relying on `backup.sh` alone for a system that
moves real money.

## Production Backup SOP

`backup.sh`'s nightly `pg_dump` only ever loses up to a day of data — every
collection, allocation, and reversal since the last dump — if Postgres is
lost between runs. For a system whose ledger is the source of truth (§16),
that gap is not acceptable at go-live; it needs **WAL archiving** on top,
so any point in time can be restored (PITR), not just yesterday's snapshot.
This system does not ship WAL archiving itself — Postgres's WAL mechanism
is configured on the `postgres` service/host, not in application code —
but the Ops team must put one of these in place before go-live:

- **[pgBackRest](https://pgbackrest.org/)** — full/incremental base backups
  plus continuous WAL archiving, parallel backup/restore, and built-in
  restore-verification. The more common choice for a self-hosted single- or
  multi-node Postgres like this stack's `postgres:16` service.
- **[WAL-G](https://github.com/wal-g/wal-g)** — similar continuous
  WAL-archiving model, simpler to configure, ships as a single Go binary;
  a common pairing with S3-compatible storage (this stack already runs
  MinIO, which either tool can archive to instead of/alongside a managed
  cloud store).

Either one needs, at minimum:

1. `archive_mode = on` and an `archive_command` in `postgresql.conf` (or an
   equivalent `ALTER SYSTEM` from `docker compose exec postgres psql`)
   pointing at the chosen tool's archive-push command, so every completed
   WAL segment is shipped continuously, not just at dump time.
2. A periodic full base backup (the tool schedules this, `backup.sh` does
   not) that the continuous WAL stream layers on top of.
3. A restore *runbook*, tested against a scratch instance before it's
   trusted — restoring a base backup and replaying WAL up to a chosen
   target time is a different operation from `gunzip | psql` above, and the
   first time it's exercised should not be during a real incident.
4. Retention and monitoring: alert if `archive_command` starts failing
   (WAL segments pile up in `pg_wal/` and can eventually force Postgres to
   stop accepting writes) — this is the failure mode that makes WAL
   archiving worse than no archiving at all if it's set up and then never
   watched again.

Until this is in place, `backup.sh`'s nightly dump is the *only* recovery
point this system has — worth stating plainly to whoever signs off go-live,
not just implying it. This is also where ARCHITECTURE.md §24's open
question **Q8** ("on-premise or cloud hosting, and who operates backups?")
gets answered in practice — pgBackRest/WAL-G's own storage target and who
operates the restore drill both follow directly from that decision.

## Production considerations worth knowing about

- **Object storage over HTTPS.** `caddy` now TLS-fronts MinIO's S3 API at
  `s3.{$DOMAIN}` (`Caddyfile`), and is given a matching network alias so
  containers on the `backend` network resolve that same hostname straight
  to `caddy` internally (`docker-compose.yml`'s `caddy.networks.backend.aliases`)
  — no public round-trip needed for the API's own server-side calls
  (`uploadBuffer`, `verifyStoredObject` in `s3.service.ts`). For a real
  internet-facing deployment, set `S3_ENDPOINT=https://s3.${DOMAIN}` in
  `.env` once `DOMAIN` has real DNS. MinIO's `9000`/`9001` are published on
  `127.0.0.1` only, so the plain-HTTP path and the console are never
  reachable from the network (open the console with
  `ssh -L 9001:127.0.0.1:9001 <server>`). Local/staging with `DOMAIN=localhost` can keep the
  default `http://localhost:9000` — routing that case through
  `https://s3.localhost` works too, but Caddy's self-signed local
  certificate isn't trusted by Node's default TLS validation, so the `api`/
  `worker` containers' own S3 calls would need extra CA-trust configuration
  to use it, which isn't set up here. Switching to real AWS S3 instead —
  `packages/api/.env.example`'s own comment already names that as the
  intended production target ("MinIO locally, AWS S3 in production") —
  sidesteps this entirely.
- **Socket.IO behind the `/api` prefix.** `apps/web/src/lib/socket.ts`
  derives the Socket.IO connection's `path` from `NEXT_PUBLIC_API_URL`
  specifically so it lands under the same `/api/*` Caddy route as REST
  calls — if you change how the API is exposed, keep that in mind.
- **`api`/`worker` scale independently** (§3) — `docker compose up -d
  --scale api=3` is safe; don't scale `migrate` (it's a one-shot) or run it
  concurrently with itself.
