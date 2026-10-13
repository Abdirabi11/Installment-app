# Pre-Deployment Session — Completion & Audit Log

| | |
|---|---|
| **Date** | 13 October 2026 |
| **System** | TAKSİT TAKİP SİSTEMİ (installment receivables tracking) |
| **Baseline commit** | `433a274` "Production release" (`origin/main`) |
| **Companion record** | [`2026-10-13-system-status.md`](./2026-10-13-system-status.md) |

Each entry is marked with how it was established:

- **Verified:** checked directly during the session (command output, file
  contents or a database query).
- **Reported:** done by the developer outside the session and confirmed by
  them, but not re-checked here.
- **Decided:** a scope or policy decision made by the developer or client.

---

## 1. Database & Seeding Realignment

| # | Item | Basis |
|---|---|---|
| 1.1 | **Local database wiped and re-bootstrapped** with `seed-production` (10 branches, 35 users). All accounts could log in. | Reported |
| 1.2 | **Migration state:** all 17 migrations in `packages/api/prisma/migrations` are applied to the local database, none unfinished. | Verified (`_prisma_migrations`) |
| 1.3 | **Old placeholder branch codes retired.** Users pointing at the non-existent `KDK`/`CNK` branches would have failed the seed's branch check. Every user now references one of the 10 real codes. | Verified |
| 1.4 | **10 real clinic branches** with fixed codes. | Verified |
| 1.5 | **Branch-name cleanup:** brand prefix removed (`AvrupaDİŞ Ataşehir` → `Ataşehir`); `Esenyurt-eskule` → `Esenyurt-Eskule`; `Bahçelievler-Istwest` → `Bahçelievler-İstwest` (Turkish dotted İ, matching the dev seeder). | Decided, applied |
| 1.6 | **Go-live seed scope reduced to 5 bootstrap accounts:** `SYSTEM_ADMIN`, `GENERAL_MANAGER`, and the Avcılar branch manager and 2 collection agents. Accounting and the other nine branches are onboarded by the clinic through the Admin UI. | Decided, applied |

**Final branch list**

| Code | Branch | Code | Branch |
|---|---|---|---|
| AMB | Ambarlı | BYK | Beykent |
| ATS | Ataşehir | BYL | Beylikdüzü |
| AVC | Avcılar | AGR | Esenyurt-Agora |
| ISW | Bahçelievler-İstwest | SKU | Esenyurt-Eskule |
| BHC | Bahçeşehir | SFK | Sefaköy |

> **Note:** the local database still holds the earlier branch names and all 35
> users. A local `seed-production` run with the new config will stop at `ATS`,
> because the script refuses to rename an existing branch. Wipe the local
> database first if a local rehearsal is needed. The production database
> starts empty, so this does not affect go-live.

---

## 2. Security & Hardening (P0 Blockers)

### P0-1: No hardcoded passwords in the production seed (resolved)

- `production-seed.json` contains **no `password` fields**. **Verified.**
- With no password configured, `seed-production.ts` generates a random
  temporary password for each account: `randomBytes(24)` in base64url, which
  is 32 characters. It hashes it with Argon2id, sets `mustChangePassword`, and
  prints the credentials **once** at the end of the `--apply` run.
  **Verified** in the source.
- The shared development password is **retired**. It remains in git history
  (`production-seed.example.json` at `433a274`) and in the dev data seeder
  (`packages/api/scripts/seed-dev-data.ts`), which is acceptable for local
  data only. The repository is private: the unauthenticated GitHub API
  returns 404 for it.

### P0-2: Seed execution in throwaway containers (verified, pattern already in place)

- The `seed-production` service (`docker-compose.yml`, part of `433a274`)
  works as follows. **Verified.**
  - It runs only on request, through `docker compose run --rm`. It is behind
    the `tools` profile, so `docker compose up` never starts it.
  - It mounts the config read-only from `./production-seed.json`. The file is
    gitignored and dockerignored, so it never enters an image or the
    repository.
  - With `--rm`, the container and its log file are deleted when the run
    exits. The printed credentials therefore do not stay in
    `docker compose logs`.
- What `--rm` does **not** cover: the credentials are still shown in the
  operator's terminal. The deployment procedure therefore requires three
  steps right after the run:
  1. copy the credentials straight into the password manager;
  2. run `clear`;
  3. delete the config with `shred -u production-seed.json`.

  Avoid running the seed inside a recorded shell session (`script`,
  tmux logging).

### P0-4: Audit-log immutability migration (verified, with one follow-up)

- `20260917090000_audit_immutability/migration.sql` is tracked in git and
  present in the migration directory. **Verified.**
- It creates the `audit_no_change` trigger: `BEFORE UPDATE OR DELETE` on
  `audit_logs`, which raises `audit_logs is append-only`. The trigger is
  present and enabled in the local database. **Verified** (`pg_trigger`).
  `prisma migrate deploy` applies it in production with the other
  migrations.
- **Follow-up, not yet resolved:** the trigger stops the application from
  changing audit rows. It does not stop a database owner or superuser, who
  can disable or drop it, or `TRUNCATE` the table. The migration's
  `REVOKE UPDATE, DELETE` targets a least-privilege `app_user` role that
  does not exist yet. Locally the app connects as a superuser, and the
  Docker stack connects as `POSTGRES_USER`, which owns the database.
  Provisioning `app_user` (ARCHITECTURE.md §14) and pointing `DATABASE_URL`
  at it is the remaining hardening step. Until then, append-only is enforced
  against the application, not against a database administrator.

### Other findings and fixes this session

| Finding | Action | Basis |
|---|---|---|
| Release work (including `seed-production.ts`) was uncommitted, so a server `git clone` would have missed it | Developer committed and pushed `433a274` | Verified |
| `production-seed.example.json` was committed with the shared password and a duplicated `"users"` key. JSON parsing keeps only the last key, which still had the `KDK`/`CNK` codes | Replaced with a clean template: no passwords, one user list, the 10 cleaned branch names | Verified |
| The README order (`up` before `migrate`) starts `api`/`worker` against an unmigrated schema | Deployment guide orders it: infrastructure → `migrate` → app services | Documented |
| `POSTGRES_PASSWORD` is embedded in `DATABASE_URL` | Generate it with `openssl rand -hex 24`. Base64 characters such as `/`, `+` and `=` would break the URL | Documented |
| `S3_ENDPOINT` defaults to `http://localhost:9000`, which breaks browser uploads in production | Set it to `https://s3.<DOMAIN>`, which needs its own DNS record | Documented |
| Local `.env` and `.history/` hold development secrets | Never copied to the server. Every production secret is generated fresh on the host | Documented |

---

## 3. Documentation & Milestones

| Item | Status |
|---|---|
| `production-seed.example.json`: duplicate key and passwords removed, branch names cleaned | ✅ Done, **pending commit** |
| `docs/milestones/2026-10-13-system-status.md`: system overview, achievements, current stage, open items, next steps; updated for the 5-user scope and the clean branch names | ✅ Done, **pending commit** |
| `docs/milestones/2026-10-13-session-audit-log.md`: this record | ✅ Done, **pending commit** |
| Production environment variable review and Phase 0–8 deployment guide | ✅ Delivered in session (not stored in the repository) |

---

## 4. Current Status & Readiness

| Check | Result | Basis |
|---|---|---|
| Type checking (`shared`, `domain`, `api`, `web`) | ✅ Clean | Verified |
| Domain unit tests | ✅ 345 / 345 passing, 18 files | Verified |
| API integration tests (separate `alacak_takip_test` database) | ✅ Passing at last run | Reported |
| Release on GitHub | ✅ `433a274` on `origin/main`, local `main` in sync | Verified |
| Working tree | ⚠️ 3 documentation and template files uncommitted (section 3) | Verified |
| Production seed config | ✅ 10 branches and 5 users, no passwords | Verified |

**Readiness:** the application code is released and in sync with
`origin/main`. Once the three files above are committed and pushed, the
repository is ready for **Phase 1 (DNS)** and **Phase 2 (Ubuntu server
provisioning)**.

```bash
git add production-seed.example.json docs/milestones/
git commit -m "docs: go-live milestone and session audit log; password-free example seed"
git push origin main
```

### Carried forward to go-live

1. Replace the placeholder emails for the 5 seed accounts (`example.com`,
   `dev.alacak.test`) before the production `--apply`.
2. Provision the least-privilege `app_user` database role (P0-4 follow-up).
3. Backups: schedule the nightly `pg_dump` with an off-site copy; plan WAL
   archiving (open question Q8).
4. Keep the legal gates off at launch:
   - `COMMS_MODE=log`;
   - `AUTOMATED_DEBTOR_SMS_ENABLED=false` (Q7);
   - `AI_ASSIST_ENABLED=false` (Q9).
