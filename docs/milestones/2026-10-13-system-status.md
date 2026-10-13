# TAKSİT TAKİP SİSTEMİ — System Summary and Current Status

| | |
|---|---|
| **Milestone** | Feature-complete — ready for production deployment |
| **Date** | 13 October 2026 |
| **Release commit** | `433a274` "Production release" (`main`, pushed to `origin/main`) |
| **Repository** | `github.com/Abdirabi11/Installment-app` (private) |
| **Reference documents** | `ARCHITECTURE.md` (design & invariants), `README.md` (operations & go-live) |

---

## 1. System Overview

### Purpose

TAKSİT TAKİP SİSTEMİ (*Taksitli Alacak Takip Modülü*) is the installment-receivables
tracking system for a multi-branch dental clinic group in Istanbul. Patients
pay for treatment in installments. The system follows each receivable file from
opening to final payment:

- **Customers and receivable files:** patient records, plans and installment schedules.
- **Collections:** posting payments through a deterministic allocation engine,
  plus append-only reversals and refunds.
- **Follow-up:** promises to pay, tasks, notifications and restructuring
  (rolling over an overdue balance into a new plan).
- **Oversight:** branch and executive dashboards, aging, cash-flow outlook,
  staff performance, a financial audit trail, and PDF/Excel exports.

Money is the core concern. Amounts are stored as exact minor units (kuruş),
never floating point. Financial records are never edited or deleted after
posting; corrections are new, reversing entries. Every business change writes
its audit-log row in the same database transaction as the change itself.

### Organisation model

- **Branches:** 10 clinic branches.
- **Roles:**
  - `SYSTEM_ADMIN`: IT administration.
  - `GENERAL_MANAGER`: owner / executive view.
  - `ACCOUNTING`: head-office finance.
  - `BRANCH_MANAGER`: one branch.
  - `COLLECTION_AGENT`: one branch, their own portfolio.
- Branch-scoped roles see only their own branch's data. The API enforces this
  scoping, not only the UI.

### Technology stack

| Layer | Technology |
|---|---|
| Language | TypeScript (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`) on Node.js 22 LTS |
| Monorepo | pnpm workspaces: `packages/shared` (Zod schemas), `packages/domain` (pure business logic), `packages/api`, `apps/web` |
| Frontend | Next.js 15, React 19, TanStack Query, React Hook Form, Zustand, Tailwind CSS 4 |
| API | Express 5, Zod validation shared with the frontend, helmet, CSP with per-request nonces |
| Database | PostgreSQL 16. Prisma 5.22 for schema, migrations and CRUD; parameterised raw SQL for row locking, reports and window functions |
| Cache, queues, realtime | Redis 7, BullMQ (background worker and nightly jobs), Socket.IO with the Redis adapter |
| Security | Argon2id passwords, RS256 JWT access tokens with rotating refresh tokens, TOTP 2FA, AES-256-GCM field encryption with blind indexes for identity numbers, Redis-backed tiered rate limits |
| Documents | S3-compatible object storage (MinIO, self-hosted); PDFKit and ExcelJS exports |
| Communications | Nodemailer (SMTP), Twilio (SMS). Ships in `log` mode: messages are rendered and logged, not sent |
| Observability | Pino structured logs with request IDs, Prometheus metrics (prom-client) |
| Deployment | Docker Compose: Caddy (automatic TLS) → `api` / `web`; `worker` (same image as `api`); `postgres`, `redis`, `minio`; one-off `migrate` and `seed-production` services |

---

## 2. Key Achievements

### Strict role-based access control (RBAC)
- Five roles with explicit permissions, enforced in API middleware and mirrored
  in the UI. Branch scope is applied on every list, filter, dashboard and
  drill-down. A branch-scope leak in list filters was found and closed.
- Customers and files can only be assigned to staff of their own branch.
- Identity rules are separated:
  - `MANAGE_USERS` covers routine edits such as name and email.
  - `MANAGE_USER_SECURITY` covers role, branch, password and permissions.
    Only `SYSTEM_ADMIN` holds it.
- Sensitive permissions (`COLLECTION_CANCEL`, `REFUND_ISSUE`, …) are granted
  one by one by the administrator. No role gets them automatically.
- `GENERAL_MANAGER` can remotely end any staff member's sessions
  (`TERMINATE_SESSIONS`).

### 2FA step-up security
- `SYSTEM_ADMIN`, `GENERAL_MANAGER` and `ACCOUNTING` must set up TOTP 2FA at
  their first login.
- Security-critical actions require a fresh 2FA step-up even within a valid
  session: role/branch changes, password resets and sensitive-permission
  grants.
- Login hardening:
  - constant-time login (fixes a timing attack);
  - refresh-token rotation with a grace window;
  - tiered rate limits so staff sharing one office IP are never locked out
    together.

### User Management dashboard
- Full staff lifecycle for administrators: create, list, filter and view
  detail pages.
- **Edit details:** correct a user's name and/or sign-in email. The change is
  audited with old and new values and a mandatory reason.
- **Change access:** change role and/or branch behind a 2FA step-up. The
  change ends the user's sessions. It is refused on one's own account, and
  refused while the user still holds open work that the change would strand.
- Session management, sensitive-permission grants, and a full audit trail of
  every identity change.
- **Şube Yönetimi (branch management):** create, rename and delete branches.

### Password reset flow
- An administrator-initiated reset (`POST /admin/users/:id/password-reset`)
  requires `SYSTEM_ADMIN`, a fresh 2FA step-up, a reason and an idempotency
  key.
- It issues a one-time temporary password, shown once. The idempotent
  response is cached encrypted.
- The reset sets `mustChangePassword`, ends all the user's sessions and is
  written to the audit log.
- It can never be used on one's own account.

### Production bootstrap (`seed-production`)
- `packages/api/scripts/seed-production.ts` creates the clinic's branches and
  first staff accounts from a JSON config, and nothing else. It refuses to run
  on a database that already holds customers or files.
- **Dry run by default.** `--apply` commits everything in a single
  transaction, so either the whole bootstrap lands or none of it.
- Every account is created with an Argon2id hash and `mustChangePassword`.
  Accounts without a configured password get a random 32-character one. The
  credentials are printed once, as a table.
- **Rerunnable:** existing branches and users are never changed. A config
  that disagrees with an existing account is reported and refused.
- `production-seed.json` holds personal data and possibly passwords. It is
  gitignored and dockerignored, and is mounted read-only into the one-off
  Docker service at run time.
- A full config (10 branches, 35 users) was validated and applied locally.
- **Production scope (decided 2026-10-13):** essential users only:
  - the `SYSTEM_ADMIN` and the `GENERAL_MANAGER`;
  - the Avcılar branch staff: 1 branch manager and 2 collection agents.

  The clinic creates all other staff (accounting and the other nine branches)
  in the Admin UI as they onboard. No passwords are in the config, so each of
  the 5 accounts gets a random 32-character password on the server.

### Also completed in earlier sprints
- **Collections:** allocation engine, posting controls (backdating window,
  amount ceiling, overpayment limits), append-only reversals and refunds, and
  cancelling a file opened by mistake.
- **Follow-up and jobs:** restructuring/rollover, promises and tasks, realtime
  notifications, and nightly jobs (chunked, Istanbul timezone enforced across
  the ledger and jobs).
- **Dashboards:** executive and branch dashboards with clickable drill-through
  to the underlying lists, cash-flow outlook and staff performance.
- **Finansal Denetim:** the financial audit screen for the GM and the
  administrator.
- **Exports:** PDF and Excel report files with Turkish formatting.
- **Data protection (KVKK):** identity numbers are encrypted at rest and kept
  out of URLs and logs; MinIO is bound to loopback and fronted by TLS.
- **Scale:** paginated drill-through, socket rate limiting, bounded database
  connection pools.

---

## 3. Current Stage

**Local development is feature-complete, and the release is committed and
pushed. We are at the start of Phase 1 (DNS) of the deployment plan.**

| Item | Status |
|---|---|
| Feature scope | ✅ Complete |
| Type checking (`shared`, `domain`, `api`, `web`) | ✅ Clean, all four packages (verified 2026-10-13) |
| Domain unit tests | ✅ 345 / 345 passing, 18 files (verified 2026-10-13) |
| API integration tests | ✅ Passing at last run (reported by the developer; not re-run for this snapshot). They run against the separate `alacak_takip_test` database, never the dev database |
| Local database | ✅ Wiped and re-bootstrapped with `seed-production`: **10 real branches, 35 users** (the full config, before the scope reduction and branch-name cleanup); all users can log in |
| Production seed config | ✅ Final: 10 branches (clean names) and 5 users (SYSTEM_ADMIN, GENERAL_MANAGER, Avcılar manager + 2 agents), no passwords |
| Phase 0: code to GitHub | ✅ Release commit `433a274` is on `origin/main`. Follow-up to commit: the clean example seed file and this milestone record |
| Phase 1: DNS | ⏳ Next |

### Branches configured

| Code | Branch | Code | Branch |
|---|---|---|---|
| AMB | Ambarlı | BYK | Beykent |
| ATS | Ataşehir | BYL | Beylikdüzü |
| AVC | Avcılar | AGR | Esenyurt-Agora |
| ISW | Bahçelievler-İstwest | SKU | Esenyurt-Eskule |
| BHC | Bahçeşehir | SFK | Sefaköy |

### Open items to resolve before or at go-live

1. **First-login credentials (resolved):**
   - The shared password used locally (and in the dev data seeder) is in git
     history and is **retired**.
   - `production-seed.json` now has no `password` fields. Every production
     account gets its own random 32-character password, printed once by
     `--apply`.
   - `mustChangePassword` makes each person choose their own password at
     first login. Hand out the 5 accounts on go-live day.
2. **Example seed file (fixed, pending commit):** `production-seed.example.json`
   has been replaced with a clean template:
   - no passwords;
   - a single `"users"` list (the duplicated key is gone);
   - the 10 real branch codes and the cleaned-up names: "AvrupaDİŞ"
     removed from Ataşehir; "Bahçelievler-İstwest" and "Esenyurt-Eskule"
     capitalised;
   - placeholder head-office and branch staff entries.

   The old version stays in the history of `433a274`, which is why the old
   password is retired (item 1).
3. **Placeholder emails:** the admin and GM use `@example.com` and the
   Avcılar staff use `@dev.alacak.test`. Replace them with real addresses (in
   the config before seeding, or in the admin screen afterwards).
4. **Backups:** the nightly `pg_dump` (`scripts/backup.sh`) can lose up to a
   day of collections. WAL archiving (pgBackRest or WAL-G) and an off-site
   copy are recommended before real money is entered. This is open question
   Q8: who operates the backups.
5. **Legal gates, kept off at launch:**
   - automated debtor SMS (`AUTOMATED_DEBTOR_SMS_ENABLED`, İYS, Q7);
   - the AI call assistant (`AI_ASSIST_ENABLED`, KVKK/DPA, Q9);
   - live email/SMS sending (`COMMS_MODE=log`).

---

## 4. Next Steps

1. **DNS (Phase 1):** point A records for the production domain and for
   `s3.<domain>` at the server's public IP. Confirm with `dig` before starting
   Caddy, so the Let's Encrypt certificate request succeeds.
2. **Ubuntu server provisioning (Phase 2):**
   - create a non-root `deploy` user with SSH-key-only login;
   - set up a `ufw` firewall allowing only 22, 80 and 443;
   - enable unattended security upgrades;
   - install Docker Engine and the Compose plugin;
   - add swap if the server has less than 4 GB of RAM, for the Next.js build.
3. **Configuration (Phase 3):** clone the repository and generate fresh
   production secrets on the server: Postgres and MinIO credentials, the RS256
   JWT keypair, `ENCRYPTION_KEY` and `BLIND_INDEX_KEY`. Back up the encryption
   keys offline.
4. **Build, migrate, start (Phases 4–5):** build the images, start the
   infrastructure, run `prisma migrate deploy`, start the application, then
   verify the health endpoints and TLS.
5. **Bootstrap and hand-over (Phases 6–8):**
   - dry-run and then `--apply` `seed-production` with the final config;
   - store the credentials securely and shred the config file on the server;
   - first logins with 2FA enrolment, then sensitive-permission grants;
   - schedule backups with an off-site copy.
