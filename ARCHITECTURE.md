Taksitli Alacak Takip Modülü — System Architecture & Business Rules
Version: 2.0 — standalone API architecture Source spec: Taksitli Alacak Takip Modülü — Yazılım Teknik Şartnamesi, 2026-08-24 (43 sections) Supersedes: v1.0 (Next.js monolith design) Status: Technical design for client review and implementation

0. How to read this document
The client spec says what. This says how, and fixes the decisions that are expensive to reverse.

If you read only three sections, read §4 Invariants (what the database must never permit), §7 Domain model (the schema everything else derives from), and §9 Allocation engine (the one algorithm where a bug costs the client money).

§25 lists where this design deviates from the client spec and where it deviates from the originally requested stack, with reasons. Nothing has been changed silently.

1. Technology decisions
1.1 Language and runtime — TypeScript on Node.js 22 LTS
Chosen over Python and over plain JavaScript.

Against Python: the frontend is Next.js/React. One language across both ends means the Zod schemas that validate an API request are the same objects that type the React form and the same objects that generate the OpenAPI document. With Python you maintain Pydantic models on one side and TypeScript types on the other, and they drift — silently, and usually in the money-handling code. BullMQ is Node-native; the Python equivalents (Celery, RQ) would add a second runtime to deploy and monitor. Python wins on data analysis, which this system does not do.

Against plain JavaScript: not a real option here. This system moves money between accounts. strict: true, noUncheckedIndexedAccess, exactOptionalPropertyTypes, no any outside declared boundaries. The compiler is the cheapest reviewer you will ever have.

Framework: Express 5. Stable, familiar, enormous middleware ecosystem. Fastify is measurably faster and this system will never be throughput-bound — a collection posting is one transaction with a row lock, not a hot path. Familiarity beats benchmarks on a fixed-scope project.

1.2 Persistence — PostgreSQL 16 with Prisma and raw SQL
This is not an either/or. Each tool covers what the other does badly.

Prisma owns: schema definition, migrations, entity CRUD, relation loading, transaction orchestration ($transaction), typed results. It is the source of truth for the schema.

Raw SQL (via $queryRaw with tagged templates) owns:

Every report. Window functions for running balances, FILTER aggregates for aging buckets, GROUPING SETS for branch/staff rollups — Prisma's query API cannot express these and shouldn't try.
Pessimistic locking: SELECT ... FOR UPDATE on the plan row during collection posting.
The statement query (§19), which needs SUM() OVER (ORDER BY ...).
Bulk status sweeps in the nightly job.
Raw SQL lives only in repositories/sql/ as named, parameterised functions. Never inline in a service, never string-concatenated. Every one takes typed parameters and returns a Zod-validated row shape.

Postgres features used deliberately: numeric(18,2) for money, date (not timestamptz) for due dates, partial unique indexes for invariants, CHECK constraints, triggers for audit immutability, row-level locking for concurrency.

1.3 Full stack summary
Concern	Choice
Runtime	Node.js 22 LTS
Language	TypeScript, strict
HTTP	Express 5
Validation	Zod (shared with frontend)
ORM	Prisma 5.22.0 (exact pin) + raw SQL for reports and locking — see §25.3
Database	PostgreSQL 16
Cache / queue backend	Redis 7
Jobs	BullMQ (queues + repeatable schedules)
Domain events	In-process typed emitter → BullMQ for side effects
Auth	Argon2id, JWT access + rotating refresh (no 2FA — removed 2026-10-29)
Rate limiting	express-rate-limit + rate-limit-redis
Security headers	helmet
Logging	Pino, structured, with request context
Metrics	prom-client
Tracing	AsyncLocalStorage request context + requestId propagation
Realtime	Socket.IO with Redis adapter
Email	Nodemailer
SMS / WhatsApp	Twilio
File storage	S3-compatible (MinIO / AWS S3) — see §25.2
PDF	PDFKit
Excel / CSV	ExcelJS, csv-writer
Frontend	Next.js 15, React 19, TypeScript, TanStack Query
2. Repository layout
pnpm workspace monorepo. One repository, three packages, shared types across the wire.

alacak-takip/
├─ packages/
│  ├─ shared/                  # zero runtime deps beyond zod
│  │  ├─ schemas/              # Zod: requests, responses, enums
│  │  ├─ types/                # inferred types
│  │  └─ money/                # Money value object, formatting
│  │
│  ├─ domain/                  # PURE. no express, no prisma, no redis, no Date.now()
│  │  ├─ allocation/           # allocate(), reversal computation
│  │  ├─ schedule/             # generateSchedule(), due-date stepping
│  │  ├─ aging/                # bucketFor(), overdueDays()
│  │  ├─ risk/                 # computeRiskScore()
│  │  ├─ statement/            # ledger → statement lines
│  │  └─ state/                # transition tables + guards
│  │
│  └─ api/
│     ├─ src/
│     │  ├─ app.ts             # express assembly
│     │  ├─ server.ts          # http + socket.io bootstrap
│     │  ├─ worker.ts          # separate entrypoint: BullMQ workers
│     │  ├─ config/            # env parsing via Zod — fails fast
│     │  ├─ middlewares/
│     │  │  ├─ requestId.middleware.ts
│     │  │  ├─ traceContext.ts
│     │  │  ├─ responseTime.middleware.ts
│     │  │  ├─ auth.middleware.ts
│     │  │  ├─ rbac.middleware.ts
│     │  │  ├─ idempotency.middleware.ts
│     │  │  ├─ validate.middleware.ts
│     │  │  ├─ rateLimit.middleware.ts
│     │  │  └─ error.middleware.ts
│     │  ├─ routes/            # thin: parse → call service → serialise
│     │  ├─ handlers/
│     │  ├─ services/          # use cases, transaction boundaries
│     │  ├─ repositories/
│     │  │  └─ sql/            # named raw queries
│     │  ├─ events/            # emitter, event catalogue, handlers
│     │  ├─ jobs/              # BullMQ queues, workers, schedules
│     │  ├─ webhooks/          # inbound receivers + outbound dispatcher
│     │  ├─ realtime/          # socket.io namespaces, auth, rooms
│     │  ├─ comms/             # nodemailer, twilio adapters
│     │  ├─ files/             # s3 adapter, signed URLs, virus scan hook
│     │  ├─ exports/           # pdfkit, exceljs, csv
│     │  ├─ observability/     # pino logger, logWithContext, prom metrics
│     │  └─ security/          # argon2, jwt, encryption at rest
│     └─ prisma/
│        ├─ schema.prisma
│        └─ migrations/
│
└─ apps/web/                   # Next.js — imports packages/shared and packages/domain (pure functions only)
The rule that makes this work: packages/domain has no I/O and no dependency on api. Current date is always a parameter, never new Date() inside a domain function. This is what makes the money logic testable and reproducible.

apps/web may import packages/domain because domain is pure: the same allocate() and generateSchedule() that the API runs power the UI's live previews (collection allocation, plan preview), so the preview never drifts from the posted result. The server stays authoritative — a web-side result is a preview only and is never trusted as input. The dependency points one way: domain and shared must never import from apps/web or packages/api.

3. Runtime topology
Two Node processes from the same image, different entrypoints.

                    ┌─────────────┐
   browser ────────▶│   Caddy     │  TLS, HSTS, gzip
                    └──────┬──────┘
                    ┌──────┴──────────────────┐
                    ▼                         ▼
            ┌──────────────┐          ┌──────────────┐
            │ api (N inst) │          │ Next.js web  │
            │ express      │          └──────────────┘
            │ socket.io    │
            └───┬──────┬───┘
                │      │
        ┌───────▼──┐ ┌─▼────────┐        ┌──────────────┐
        │ Postgres │ │  Redis   │◀───────│ worker (1-2) │
        └──────────┘ └──────────┘        │ BullMQ       │
                                         └──────┬───────┘
                                                ▼
                                    S3 / SMTP / Twilio / webhooks
api serves HTTP and websockets and never runs jobs. worker runs BullMQ processors and never serves HTTP. They scale independently, and a slow PDF export cannot block a collection posting.

4. Core invariants
Non-negotiable. Each has a named enforcement mechanism and a test.

ID	Invariant	Enforcement	Spec
INV-1	downPayment + Σ installments = file total	Checked in transaction; plan cannot leave DRAFT otherwise	§9, §41
INV-2	A collection's allocations plus any advance banked from its remainder sum exactly to its amount	Service check inside transaction + nightly reconciliation	§9, §12.3
INV-3	Allocations per installment never exceed its amount	Check under row lock	§13
INV-4	Collections are never deleted or updated after posting	DB grant revoked + reversal-only model	§16, §17
INV-5	At most one ACTIVE plan per file	Partial unique index	§24
INV-6	Restructuring supersedes, never mutates	supersedes_id, prior plan SUPERSEDED	§24
INV-7	Overpayment is never discarded	Posting rejected without a disposition	§15
INV-8	Every financial mutation writes audit in the same transaction	Audit write inside service transaction	§36
INV-9	Audit rows cannot be updated or deleted by anyone	Revoked grants + raising trigger	§36
INV-10	Refunds are a distinct type from collections	Separate table and ledger type	§18
INV-11	Customer and receivable file are distinct entities	Separate tables	§41
INV-12	A file in legal follow-up still accepts collections	legalStatus orthogonal to status	§41
INV-13	Every write endpoint is idempotent under retry	Idempotency-Key + unique constraint	new
INV-14	Cached balances always reconcile to the ledger	Nightly reconciliation job + alert	new

INV-13 mechanics: the Idempotency-Key is claimed (IN_PROGRESS row, primary key on the key) before the handler runs, so of two concurrent duplicates exactly one executes; the other gets 409 IDEMPOTENCY_REQUEST_IN_PROGRESS with Retry-After, and later retries get the stored response replayed. A 2xx response is stored before it is sent; any other outcome releases the claim so the action can be retried. Request hashes are HMACs (bodies carry national IDs); responses carrying secrets are stored encrypted. Every POST/PUT/PATCH/DELETE route carries the middleware except a short, reasoned list of auth-flow routes — enforced by a test that walks the router. Records expire after 24 h and are purged by idempotency-gc (03:00). Residual gap: the business commit and the response store are not one transaction; if the process dies between them, a retry after the 2-minute claim lease can re-run the action — Collection's unique idempotencyKey column is the DB backstop for money.

4.1 Money
numeric(18,2) in Postgres, bigint minor units (kuruş) in application code. Never float, never JS number. Every amount is paired with a currency; no bare amounts exist anywhere in the codebase.

// packages/shared/money
export type Money = { readonly amount: bigint; readonly currency: Currency };
export const add = (a: Money, b: Money): Money => { assertSame(a, b); return { amount: a.amount + b.amount, currency: a.currency }; };
export const eq  = (a: Money, b: Money): boolean => a.currency === b.currency && a.amount === b.amount;
Comparison is exact integer equality. There is no tolerance epsilon in this system.

Equal-installment rounding: floor((total - down) / n) per line, remainder added to installment 1. Client must confirm first-vs-last — it is visible on the printed plan.

4.2 Dates
Due dates are date. Timestamps are timestamptz in UTC. Business-day logic runs in Europe/Istanbul. "Today" is computed once per request and threaded down as a parameter.

Fixed due day (§8): each date is min(anchorDay, daysInMonth) computed from the anchor independently, not chained from the previous date. 31 → 28 Feb → 31 Mar.

5. Financial model — two layers
Layer A — Ledger. Chronological record of value movement at customer and file level. Drives the statement (§19) and all balances. Types: DEBT, COLLECTION, REFUND, WRITE_OFF, DISCOUNT, ADVANCE_IN, ADVANCE_APPLIED, REVERSAL.

Layer B — Allocation. Which installment each collection paid. Drives installment status, aging, cash-flow projection.

One collection → one ledger entry → one or more allocations. A customer advance → ledger entry, no allocations until applied.

Ledger conventions — cash is booked exactly once; a transfer between a customer's own accounts is a balanced pair.
- COLLECTION credit (fileId = the file): the part of a payment that settled that file — the allocated amount, never the full amount of an overpayment.
- ADVANCE_IN credit (customer-level; fileId records where it came from): an overpayment's remainder banked as a CustomerAdvance (dispositions ADVANCE, REFUND and OFFSET all bank it first).
- ADVANCE_APPLIED pair when an advance is applied to a file (POST /advances/apply, or OFFSET): a debit on the advance account (fileId = the file the advance was banked from, or null) and a credit on the target file. Net zero at customer level; the target's debt goes down. The funding Collection carries fundedByAdvanceId.
- REFUND debit (customer-level): money paid back out of the advance pool. It does not change any file's debt, whichever file the refund names.
- REVERSAL debit: mirrors exactly the entry it reverses (reversesId) — the COLLECTION credit of a cancelled payment, and the ADVANCE_IN of any advance banked from it.
- DEBT debit (fileId = the file): the debt itself — one line for the file's whole totalAmount, written by plan activation in the activation transaction as the file goes DRAFT → ACTIVE, before the down payment's COLLECTION credit (on an exact timestamp tie the statement sorts DEBT first). A file's statement therefore opens on what it owes and its running balance is the open debt. Files activated before this existed were given the same line by migration 20260928170000_backfill_debt_ledger (append-only, idempotent, dated to the plan's activation, audited as ledger.debt_backfill).
- WRITE_OFF, DISCOUNT: as named (write-off and discount credit a file).
File balance (what a file still owes, per the ledger) therefore counts COLLECTION, ADVANCE_APPLIED credits, WRITE_OFF and DISCOUNT as credits, and only REVERSALs of those as debits; ADVANCE_IN, REFUND, the ADVANCE_APPLIED debit leg and reversals of ADVANCE_IN are customer-level.

Balances are derived by aggregation, never stored as mutable truth. Installment.paidAmount is a cache written in the same transaction and reconciled nightly (INV-14). If cache and ledger disagree, the ledger wins and an alert fires.

6. Security architecture
The spec calls this a financial system; it is treated as one.

6.1 Authentication
Passwords: Argon2id, m=65536, t=3, p=4. Never bcrypt, never a bare hash. Minimum 12 characters; must differ from the current one and not contain the email name. Accounts created by an administrator start on a one-time temporary password (User.mustChangePassword): every route but POST /auth/password, and the socket, refuse them until it is replaced. A password change ends every other session of the user. Deactivation (isActive = false, SYSTEM_ADMIN) is instant and total — sessions revoked, sockets cut, login refused — and reversible; nothing is deleted.
Tokens: short-lived JWT access token (15 min, RS256) + opaque refresh token stored hashed in Postgres with rotation and reuse detection. A reused refresh token revokes the entire family and alerts.
Rotation grace window: every full page load spends a refresh, so a reload fired while the previous refresh is still in flight re-presents the token that refresh just consumed. That is not reuse when all of these hold: the token was consumed by rotation (Session.rotatedAt — never by logout, admin termination or reuse detection) at most 15 s ago; the request comes from the same client (IP and user agent) as the rotation that consumed it; and the family still has a live row. It then gets a sibling session in the same family and the successor already issued stays valid, since the browser may have kept either cookie. Anything else is reuse as above, however fast. Every transaction that creates or revokes a user's sessions (rotation, sibling, logout, reuse revocation, admin termination, password change) first takes a per-user advisory lock, so a session created concurrently with a revocation can never survive it. Logout ends the login's whole family (siblings included); other devices are other families.
Transport: refresh token in an httpOnly; Secure; SameSite=Strict cookie scoped to .domain.com. Access token in memory on the client only — never localStorage.
Content-Security-Policy (web): apps/web/src/middleware.ts sets a fresh nonce per request; only nonce'd scripts run ('strict-dynamic' for their chunks; 'unsafe-eval' in development only), styles allow inline attributes (chart widths), connect-src is this origin plus the API (REST and Socket.IO), no plugins, no framing, forms to this origin only. Every page renders dynamically so each response carries its own nonce. Because the access token lives in memory, an XSS would be a session takeover — the CSP is what stands in the way.
2FA: none. Two-factor authentication (TOTP login challenge, forced enrollment, recovery codes, step-up re-entry) was removed on 2026-10-29 by client decision; sign-in is email + password for every role, and a correct password issues the session directly. Migration 20261029120000_remove_2fa dropped User.totpSecret/totpEnabled/totpLastStep, Session.mfaAt/stepUpAt and the RecoveryCode table. Security audit rows written while 2FA existed (auth.step_up_failed, auth.mfa_enrollment_failed, auth.recovery_code_used) are kept (append-only) and stay visible on the security screen; nothing writes them any more.
Password confirmation (client, 2026-10) — the lighter safeguard in 2FA's place; 2FA must not come back. High-risk actions are confirmed by re-typing one's OWN current password (no phone, no codes): cancel and correct a collection, issue a refund, apply an advance (POST /advances/apply and an OFFSET remainder by an eligible role), cancel / close a file, filing a change request and approving one (vade değiştirme, borç azaltma, borç silme — rejecting needs a note, not a password); for SYSTEM_ADMIN, grant / grant-missing / revoke permission, change role/branch, reset password, deactivate user. The body field confirmPassword is checked by requirePasswordConfirmation (after RBAC, before the idempotency claim and body validation), which removes it from the body first on every request, so it never reaches the idempotency request hash or record, Zod, handlers, audit rows or logs (also redacted in pino as a backstop). Missing → 403 PASSWORD_CONFIRMATION_REQUIRED; wrong → 403 PASSWORD_CONFIRMATION_FAILED with a PASSWORD_CONFIRMATION_FAILED security event (auth.password_confirmation_failed, note = the action); 5 wrong per 15 minutes per user (the §6.4 account tier, counted on failures only, in Redis) → 429 PASSWORD_CONFIRMATION_RATE_LIMITED with Retry-After, even for the right password. CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS (default true) switches it; login/refresh return it as user.confirmPasswordForSensitiveActions so the web asks only when needed (one shared ConfirmActionDialog: summary, reason where the operation has one, password with show/hide, Onayla / Vazgeç; a wrong password keeps it open with "Şifre hatalı").
Lockout: exponential backoff per account and per IP, backed by Redis. Failed attempts are audited.
Sessions: revocable server-side; admin can terminate any session; all terminations audited. Revocation takes effect on the next request, not at JWT expiry: every authenticated request and socket handshake checks that the token's session rotation family still has a live row and the user is active (refresh rotation keeps the family alive; logout, admin termination and reuse detection do not), and a terminated session's open sockets are disconnected.
6.2 Data protection
TCKN, passport number and tax number encrypted at rest with AES-256-GCM, key from environment (KMS in production), separate from database backups. Searchable via a blind index (HMAC of the normalised value) so lookup by TCKN still works without decrypting the column.
Required customer record (client, 2026-10): every customer has a name (fullName, trimmed; blank refused on create and update), a phone number and an address; an INDIVIDUAL has a T.C. Kimlik No, a COMPANY a Vergi No (a passport is optional extra information, never a substitute). One shared rule (missingCustomerFields, @alacak-takip/shared): createCustomerSchema refuses an incomplete request (400 VALIDATION_ERROR, per field); PATCH /customers/:id checks the record the update would leave behind, merged with the stored values, inside its transaction (422 CUSTOMER_REQUIRED_FIELDS_MISSING) — so a customer created before the rule can still be edited once the edit supplies what is missing, and an individual cannot become a company without a Vergi No. The columns stay nullable in the database for those older rows; the edit form shows which number is missing.
Identity numbers never travel in a URL: lookups by TCKN, passport or tax number are POST /customers/search with the number in the body, and GET /customers is strict (any such query key is refused, not ignored). Request and error logs record the path only, never the query string. Full numbers are still decrypted for in-scope viewers of the customer card — masking plus an audited reveal is pending the client's KVKK decisions (Q5).
Customer create/update responses carry the decrypted identity numbers, so their 24-hour idempotency replay records are stored AES-256-GCM-encrypted (sensitiveResponse), never as a plaintext copy.
Documents (§37) in a private S3 bucket, no public URLs ever. Access via short-lived signed URLs (5 min) issued only after an authorization check. Every download is audited with user, document, timestamp and IP.
SHA-256 of every uploaded file stored, so tampering is detectable.
TLS 1.3 only, HSTS with preload.
helmet with a strict CSP; CORS allowlist of exactly the frontend origin, credentials: true.
Database credentials and JWT keys from environment, validated at boot by a Zod config schema — the process refuses to start with a missing or malformed secret rather than failing at 3am.
6.3 Application-layer defences
Every request body, query and param parsed by Zod. Unvalidated input never reaches a service.
Prisma parameterises by default; raw SQL uses tagged templates only. No string concatenation into SQL, enforced by an ESLint rule.
Response serialisation is explicit — DTO mappers, never res.json(entity). This prevents accidental leakage of hashes, keys or internal fields.
File uploads: extension and magic-byte check, size cap, filename sanitisation, stored under a generated key that never reflects the user-supplied name.
Error middleware returns typed error codes and never leaks stack traces or SQL in production.
6.4 Rate limiting and load management
Scope	Limit
Login	10 failed per 5 min per IP (successes not counted) + 5 per 15 min per account
Token refresh / logout	30 failed per 5 min per IP (successes not counted), separate counter
Password reset	3 per hour per account
Unauthenticated traffic (no valid access token)	300 per minute per IP, app-wide, ahead of every router
Global authenticated API	300 per minute per user (never per IP)
Write endpoints	60 per minute per user
Report generation	10 per hour per user, queued
Export (PDF/Excel)	Queued to BullMQ, max 2 concurrent per user
Tiers are keyed so that a branch office (dozens of staff behind one shared public IP) cannot lock itself out. Authenticated requests are counted per user only: the app-wide IP guard steps aside for any request whose access token signature and expiry verify (authMiddleware still checks session and user afterwards), and every authenticated route mounts globalApiRateLimiter right after authMiddleware, keyed by userId. A forged or expired token does not verify, so it stays in the per-IP bucket. The IP limits on login and refresh count only failed responses, so staff signing in together or reloading pages never use them up, while password guessing from one IP still stops after ten misses and the per-account limit caps guessing of any single account from any number of IPs.
Refresh has its own, looser failure ceiling because the access token lives only in memory: every full page load or new tab spends one refresh, and failed refreshes are routine (an expired cookie, a two-tab race). Refresh guesses no password; its token is 256-bit, rotated on every use, and reuse revokes the family, so the strict login limit buys nothing there. The web client also treats a 429 on refresh as "try again", never as a sign-out.
Behind the reverse proxy: every IP limit, audit IP and the rotation grace window key off req.ip, so the API must see the client, not Caddy. TRUST_PROXY_HOPS (env) sets Express's trust proxy to the number of proxies in front — 0 locally, 1 in docker-compose (Caddy, which replaces any client-supplied X-Forwarded-For, so a forged header cannot pick its own IP). Setting it above the real number of hops would trust a header clients control.
Backed by rate-limit-redis so limits hold across API instances. Heavy work (exports, large reports) is never done in the request cycle — the endpoint enqueues a job, returns 202 with a job id, and the client receives the result over Socket.IO or by polling.

Additional protections: body size cap (1 MB JSON, 20 MB multipart), request timeout (30 s), Postgres connection pool bounded with statement_timeout, and a circuit breaker on Twilio and SMTP so a provider outage degrades notifications instead of stalling workers.

7. Domain model
// ══════════ Organisation ══════════

model Branch {
  id       String @id @default(uuid()) @db.Uuid
  code     String @unique
  name     String
  isActive Boolean @default(true)
  users    User[]
  files    ReceivableFile[]
  createdAt DateTime @default(now())
}

model User {
  id            String @id @default(uuid()) @db.Uuid
  email         String @unique
  passwordHash  String
  fullName      String
  role          Role
  branchId      String? @db.Uuid
  branch        Branch? @relation(fields: [branchId], references: [id])
  isActive      Boolean @default(true)
  lastLoginAt   DateTime?
  permissions   UserPermission[]
  sessions      Session[]
  createdAt     DateTime @default(now())
}

enum Role { COLLECTION_AGENT BRANCH_MANAGER ACCOUNTING GENERAL_MANAGER SYSTEM_ADMIN }

model Session {
  id               String @id @default(uuid()) @db.Uuid
  userId           String @db.Uuid
  user             User @relation(fields: [userId], references: [id])
  refreshTokenHash String @unique
  familyId         String @db.Uuid     // rotation family — reuse detection
  ip               String?
  userAgent        String?
  expiresAt        DateTime
  revokedAt        DateTime?
  createdAt        DateTime @default(now())
  @@index([userId, revokedAt])
}

model UserPermission {
  userId     String @db.Uuid
  permission Permission
  grantedBy  String @db.Uuid
  grantedAt  DateTime @default(now())
  expiresAt  DateTime?
  user       User @relation(fields: [userId], references: [id])
  @@id([userId, permission])
}

enum Permission {
  DEBT_REDUCE DEBT_WRITE_OFF COLLECTION_CANCEL REFUND_ISSUE
  RESTRUCTURE_APPROVE DUE_DATE_CHANGE LEGAL_TRANSFER FILE_CLOSE
}

// ══════════ Customer ══════════

model Customer {
  id             String @id @default(uuid()) @db.Uuid
  customerNo     String @unique
  type           CustomerType
  fullName       String
  nationalIdEnc  String?            // AES-256-GCM
  nationalIdIdx  String?            // HMAC blind index for search
  passportEnc    String?
  passportIdx    String?
  taxNoEnc       String?
  phone          String
  phoneAlt       String?
  email          String?
  address        String?
  branchId       String @db.Uuid
  assignedUserId String? @db.Uuid
  riskLevel      RiskLevel @default(LOW)
  riskScore      Int @default(0)
  riskComputedAt DateTime?
  notes          String?
  files          ReceivableFile[]
  promises       PaymentPromise[]
  interactions   Interaction[]
  advances       CustomerAdvance[]
  createdAt      DateTime @default(now())
  deletedAt      DateTime?

  @@index([branchId, assignedUserId])
  @@index([phone])
  @@index([nationalIdIdx])
  @@index([riskLevel])
}

enum CustomerType { INDIVIDUAL COMPANY }
enum RiskLevel { LOW MEDIUM HIGH VERY_HIGH }

// ══════════ Receivable file ══════════

model ReceivableFile {
  id             String @id @default(uuid()) @db.Uuid
  fileNo         String @unique                  // ALC-2026-000154
  customerId     String @db.Uuid
  branchId       String @db.Uuid
  assignedUserId String? @db.Uuid
  type           ReceivableType
  description    String?
  currency       String @db.Char(3)
  totalAmount    Decimal @db.Decimal(18, 2)
  downPayment    Decimal @default(0) @db.Decimal(18, 2)
  status         FileStatus @default(DRAFT)
  legalStatus    LegalStatus @default(NONE)      // INV-12
  openedAt       DateTime @default(now())
  closedAt       DateTime?
  plans          InstallmentPlan[]
  collections    Collection[]
  refunds        Refund[]
  ledger         LedgerEntry[]
  documents      Document[]

  @@index([customerId])
  @@index([branchId, status])
  @@index([legalStatus])
}

enum ReceivableType { TEDAVI ORTODONTI }   // Alacak Türü, client 2026-10: Tedavi, Ortodonti — nothing else
enum FileStatus { DRAFT ACTIVE COMPLETED WRITTEN_OFF CANCELLED }
enum LegalStatus { NONE CANDIDATE TRANSFERRED IN_PROCEEDINGS RESOLVED }

// ══════════ Plan & installments ══════════

model InstallmentPlan {
  id               String @id @default(uuid()) @db.Uuid
  fileId           String @db.Uuid
  file             ReceivableFile @relation(fields: [fileId], references: [id])
  version          Int
  planType         PlanType
  intervalType     IntervalType
  fixedDueDay      Int?
  installmentCount Int
  status           PlanStatus @default(DRAFT)
  supersedesId     String? @db.Uuid @unique       // INV-6
  restructureId    String? @db.Uuid
  activatedAt      DateTime?
  activatedById    String? @db.Uuid
  installments     Installment[]

  @@unique([fileId, version])
  // INV-5: CREATE UNIQUE INDEX one_active_plan
  //        ON installment_plans(file_id) WHERE status = 'ACTIVE';
}

enum PlanType { EQUAL CUSTOM HYBRID }
enum IntervalType { WEEKLY BIWEEKLY MONTHLY BIMONTHLY QUARTERLY CUSTOM }
enum PlanStatus { DRAFT ACTIVE SUPERSEDED CANCELLED COMPLETED }

model Installment {
  id          String @id @default(uuid()) @db.Uuid
  planId      String @db.Uuid
  plan        InstallmentPlan @relation(fields: [planId], references: [id])
  seq         Int
  dueDate     DateTime @db.Date
  amount      Decimal @db.Decimal(18, 2)
  paidAmount  Decimal @default(0) @db.Decimal(18, 2)   // cache, reconciled nightly
  status      InstallmentStatus @default(PENDING)      // cache, derived
  carriedDueDate DateTime? @db.Date                    // cache, derived (§8.1); NULL = due on dueDate
  allocations CollectionAllocation[]

  @@unique([planId, seq])
  @@index([dueDate, status])
}

enum InstallmentStatus {
  PENDING DUE_TODAY PAID PAID_EARLY PARTIAL PARTIAL_OVERDUE OVERDUE CANCELLED
}

// ══════════ Collections ══════════

model Collection {
  id             String @id @default(uuid()) @db.Uuid
  receiptNo      String @unique
  fileId         String @db.Uuid
  customerId     String @db.Uuid
  amount         Decimal @db.Decimal(18, 2)
  currency       String @db.Char(3)
  paidAt         DateTime @db.Date
  method         PaymentMethod
  accountId      String? @db.Uuid
  isDownPayment  Boolean @default(false)
  description    String?
  documentId     String? @db.Uuid
  createdById    String @db.Uuid
  createdAt      DateTime @default(now())
  idempotencyKey String? @unique                 // INV-13

  cancelledAt      DateTime?                     // only fields written post-posting
  cancelledById    String? @db.Uuid
  cancellationNote String?
  replacesId       String? @db.Uuid              // correction chain §17

  allocations CollectionAllocation[]

  @@index([fileId, paidAt])
  @@index([paidAt, createdById])
  @@index([cancelledAt])
}

enum PaymentMethod { CASH TRANSFER EFT CREDIT_CARD CHEQUE PROMISSORY_NOTE OTHER }

model CollectionAllocation {
  id            String @id @default(uuid()) @db.Uuid
  collectionId  String @db.Uuid
  collection    Collection @relation(fields: [collectionId], references: [id])
  installmentId String @db.Uuid
  installment   Installment @relation(fields: [installmentId], references: [id])
  amount        Decimal @db.Decimal(18, 2)
  isReversal    Boolean @default(false)
  createdAt     DateTime @default(now())

  @@index([installmentId])
}

// ══════════ Ledger ══════════

model LedgerEntry {
  id          String @id @default(uuid()) @db.Uuid
  customerId  String @db.Uuid
  fileId      String? @db.Uuid
  entryDate   DateTime @db.Date
  entryType   LedgerEntryType
  debit       Decimal @default(0) @db.Decimal(18, 2)
  credit      Decimal @default(0) @db.Decimal(18, 2)
  currency    String @db.Char(3)
  description String
  sourceType  String
  sourceId    String @db.Uuid
  reversesId  String? @db.Uuid
  createdAt   DateTime @default(now())

  @@index([customerId, entryDate])
  @@index([fileId, entryDate])
}

enum LedgerEntryType {
  DEBT COLLECTION REFUND WRITE_OFF DISCOUNT ADVANCE_IN ADVANCE_APPLIED REVERSAL
}

// ══════════ Advance & refund ══════════

model CustomerAdvance {
  id                 String @id @default(uuid()) @db.Uuid
  customerId         String @db.Uuid
  amount             Decimal @db.Decimal(18, 2)
  usedAmount         Decimal @default(0) @db.Decimal(18, 2)
  currency           String @db.Char(3)
  sourceCollectionId String? @db.Uuid
  createdAt          DateTime @default(now())
}

model Refund {
  id           String @id @default(uuid()) @db.Uuid
  fileId       String @db.Uuid
  customerId   String @db.Uuid
  amount       Decimal @db.Decimal(18, 2)
  currency     String @db.Char(3)
  refundedAt   DateTime @db.Date
  reason       String
  method       PaymentMethod
  accountId    String? @db.Uuid
  approvedById String @db.Uuid
  documentId   String? @db.Uuid
  createdById  String @db.Uuid
  createdAt    DateTime @default(now())
}

// ══════════ Workflow ══════════

model PaymentPromise {
  id          String @id @default(uuid()) @db.Uuid
  customerId  String @db.Uuid
  fileId      String? @db.Uuid
  promisedAt  DateTime @db.Date
  amount      Decimal @db.Decimal(18, 2)
  currency    String @db.Char(3)
  interviewAt DateTime @db.Date
  channel     Channel
  ownerId     String @db.Uuid
  status      PromiseStatus @default(PENDING)
  keptAmount  Decimal @default(0) @db.Decimal(18, 2)
  evaluatedAt DateTime?
  note        String?

  @@index([promisedAt, status])
}

enum PromiseStatus { PENDING KEPT PARTIALLY_KEPT BROKEN CANCELLED }
enum Channel { PHONE WHATSAPP SMS EMAIL IN_PERSON OTHER }

model Interaction {
  id         String @id @default(uuid()) @db.Uuid
  customerId String @db.Uuid
  fileId     String? @db.Uuid
  taskId     String? @db.Uuid
  outcome    InteractionOutcome
  channel    Channel
  note       String?
  userId     String @db.Uuid
  occurredAt DateTime @default(now())

  @@index([customerId, occurredAt])
}

enum InteractionOutcome {
  UNREACHABLE WILL_PAY PAID_TO_VERIFY PROMISE_GIVEN WILL_PAY_PARTIAL
  DISPUTES REQUESTS_RESTRUCTURE LEGAL_MATTER WRONG_RECORD OTHER
}

model CollectionTask {
  id          String @id @default(uuid()) @db.Uuid
  customerId  String @db.Uuid
  fileId      String @db.Uuid
  type        TaskType
  dueDate     DateTime @db.Date
  ownerId     String @db.Uuid
  priority    Priority @default(NORMAL)
  status      TaskStatus @default(OPEN)
  autoCreated Boolean @default(false)
  sourceKey   String? @unique          // idempotent job output
  closedAt    DateTime?

  @@index([ownerId, status, dueDate])
}

enum TaskType { OVERDUE_CALL PROMISE_FOLLOWUP DOCUMENT_REQUEST LEGAL_PREP OTHER }
enum Priority { LOW NORMAL HIGH URGENT }
enum TaskStatus { OPEN IN_PROGRESS DONE CANCELLED }

// ══════════ Restructure, legal, documents ══════════

model RestructureRequest {
  id             String @id @default(uuid()) @db.Uuid
  fileId         String @db.Uuid
  currentBalance Decimal @db.Decimal(18, 2)
  overdueBalance Decimal @db.Decimal(18, 2)
  proposedCount  Int
  proposedAmount Decimal @db.Decimal(18, 2)
  firstDueDate   DateTime @db.Date
  reason         String
  status         ApprovalStatus @default(PENDING)
  requestedById  String @db.Uuid
  decidedById    String? @db.Uuid
  decisionNote   String?
  decidedAt      DateTime?
  newPlanId      String? @db.Uuid
  createdAt      DateTime @default(now())
}

enum ApprovalStatus { PENDING APPROVED REJECTED }

model LegalCase {
  id              String @id @default(uuid()) @db.Uuid
  fileId          String @db.Uuid @unique
  transferredAt   DateTime @db.Date
  debtAmount      Decimal @db.Decimal(18, 2)      // snapshot §26
  overdueAmount   Decimal @db.Decimal(18, 2)
  lastPaymentAt   DateTime? @db.Date
  lastContactAt   DateTime? @db.Date
  transferredById String @db.Uuid
  note            String?
  status          LegalStatus @default(TRANSFERRED)
}

model Document {
  id           String @id @default(uuid()) @db.Uuid
  fileId       String? @db.Uuid
  customerId   String? @db.Uuid
  type         DocumentType
  fileName     String
  storageKey   String                            // private bucket key
  sizeBytes    Int
  mimeType     String
  sha256       String
  uploadedById String @db.Uuid
  uploadedAt   DateTime @default(now())
  accessLogs   DocumentAccess[]
}

model DocumentAccess {
  id         BigInt @id @default(autoincrement())
  documentId String @db.Uuid
  document   Document @relation(fields: [documentId], references: [id])
  userId     String @db.Uuid
  ip         String?
  accessedAt DateTime @default(now())
  @@index([documentId, accessedAt])
}

enum DocumentType {
  CONTRACT TREATMENT_PLAN INVOICE ID_CARD PASSPORT
  PROMISSORY_NOTE PAYMENT_UNDERTAKING RECEIPT LEGAL_DOC OTHER
}

// ══════════ Audit, events, webhooks, settings ══════════

model AuditLog {
  id         BigInt @id @default(autoincrement())
  occurredAt DateTime @default(now())
  userId     String? @db.Uuid
  action     String
  entityType String
  entityId   String
  oldValue   Json?
  newValue   Json?
  ip         String?
  userAgent  String?
  requestId  String?
  note       String?

  @@index([entityType, entityId, occurredAt])
  @@index([userId, occurredAt])
  @@index([action, occurredAt])
  // INV-9: revoke UPDATE/DELETE + raising trigger
}

model DomainEventLog {
  id          BigInt @id @default(autoincrement())
  eventType   String
  aggregateId String
  payload     Json
  requestId   String?
  emittedAt   DateTime @default(now())
  @@index([eventType, emittedAt])
  @@index([aggregateId])
}

model WebhookSubscription {
  id         String @id @default(uuid()) @db.Uuid
  url        String
  events     String[]
  secret     String                     // HMAC signing key, encrypted
  isActive   Boolean @default(true)
  createdAt  DateTime @default(now())
  deliveries WebhookDelivery[]
}

model WebhookDelivery {
  id             BigInt @id @default(autoincrement())
  subscriptionId String @db.Uuid
  subscription   WebhookSubscription @relation(fields: [subscriptionId], references: [id])
  eventType      String
  payload        Json
  attempt        Int @default(0)
  statusCode     Int?
  error          String?
  deliveredAt    DateTime?
  createdAt      DateTime @default(now())
  @@index([subscriptionId, createdAt])
}

model IdempotencyRecord {
  key          String @id
  userId       String @db.Uuid
  endpoint     String
  requestHash  String
  responseCode Int
  responseBody Json
  createdAt    DateTime @default(now())
  expiresAt    DateTime
  @@index([expiresAt])
}

model SystemSetting {
  key       String @id
  value     Json
  updatedAt DateTime @updatedAt
  updatedBy String? @db.Uuid
}
Number generation (fileNo, receiptNo) uses per-year Postgres sequences inside the creating transaction — never COUNT(*) + 1, which duplicates under concurrency.

8. State machines
Implemented as explicit transition tables in packages/domain/state, not a library. Each transition declares required permission and a guard predicate.

type Transition<S, C> = {
  from: S; to: S;
  permission?: Permission;
  guard?: (ctx: C) => Result<void, DomainError>;
};

export const fileTransitions: Transition<FileStatus, FileCtx>[] = [
  { from: 'DRAFT',  to: 'ACTIVE',      guard: hasActivePlan },
  { from: 'DRAFT',  to: 'CANCELLED' },
  { from: 'ACTIVE', to: 'COMPLETED',   guard: balanceIsZero },
  { from: 'ACTIVE', to: 'WRITTEN_OFF', permission: 'DEBT_WRITE_OFF' },
  { from: 'ACTIVE', to: 'CANCELLED',   permission: 'FILE_CLOSE', guard: noCollectionsPosted },
  { from: 'COMPLETED',   to: 'ACTIVE', guard: newDebtAdded },
  { from: 'WRITTEN_OFF', to: 'ACTIVE', permission: 'DEBT_WRITE_OFF' },
];
legalStatus transitions independently: NONE → CANDIDATE → TRANSFERRED → IN_PROCEEDINGS → RESOLVED. A file in legal follow-up stays ACTIVE (INV-12).
Implementation — cancelling a file opened by mistake: POST /files/:id/cancel {reason ≥ 10 chars} (auth → rate limit → RBAC CREATE_FILE → idempotency → Zod). DRAFT → CANCELLED for anyone who can work the file (nothing is booked before activation). ACTIVE → CANCELLED additionally needs CLOSE_FILE (branch manager / GM holding FILE_CLOSE) and the noCollectionsPosted guard over live (non-cancelled) collections — a down payment counts, so money received is never made to disappear this way. Under the file lock (same order as posting): the DEBT line is reversed by an appended REVERSAL (never deleted), the plan and its installments become CANCELLED, the file's PENDING promises and OPEN/IN_PROGRESS tasks are cancelled, the status flips by compare-and-swap, one file.cancel audit row carries the reason; FileCancelled refreshes the dashboards.
A receivable file must be money still owed: totalAmount > 0 and downPayment < totalAmount (createFileSchema) — a 0 ₺ file, or one paid in full up front, would sit ACTIVE with zero-value installments and inflate every file count.

Plan: DRAFT → ACTIVE (INV-1 gate) → COMPLETED, or ACTIVE → SUPERSEDED on approved restructuring.

Collection: POSTED is terminal except for POSTED → CANCELLED. There is no edit transition — that is the entire point of §16 and §17.

Installment status is derived, the column is a cache. "due" is the effective due date — COALESCE(carriedDueDate, dueDate), §8.1:

cancelled                            → CANCELLED
paid == 0   && due >  today          → PENDING
paid == 0   && due == today          → DUE_TODAY
paid == 0   && due <  today          → OVERDUE
0 < paid < amount && due >= today    → PARTIAL
0 < paid < amount && due <  today    → PARTIAL_OVERDUE
paid == amount && firstAlloc < due   → PAID_EARLY
paid == amount                       → PAID

8.1 Devreden Bakiye — carry-forward of an underpaid installment (client, 2026-10)
When an installment is partly paid (0 < paid < amount) and a later installment of the plan is still open, its unpaid remainder is carried forward: it is owed together with that later installment and falls due on that installment's date. 20.000 ₺ due, 18.000 ₺ paid → 2.000 ₺ moves to #2, which reads 22.000 ₺ (20.000 + 2.000 devreden); #1 shows "Devredildi".
The client asked for the underpaid installment to be marked PAID and #2's amount raised. That was refused: it rewrites posted financial records (INV-4 spirit, CLAUDE.md §6), mutates a plan outside restructuring (INV-6) and its PERM approval, misstates what was paid, and nightly reconciliation would undo it. Instead the carry is derived, never stored as money:
- Amounts, allocations and contractual dueDate never change. AUTO allocation still pays the oldest open remainder first, so the next 22.000 ₺ payment closes the carried 2.000 ₺ and #2 alike.
- Rule (pure domain state/carryForward.ts, over non-cancelled installments in (dueDate, seq) order): only a partly paid installment carries (an untouched one is plainly overdue); its remainder goes to the next open installment with nothing paid, else the last open installment after it, else nowhere (the last one owed keeps its own date). Partly paid installments in between carry to the same target. Σ carried out = Σ carried in; the open balance is unchanged.
- Installment.carriedDueDate caches the target's due date (NULL = not carried). It is recomputed for the whole plan, under the plan lock, wherever paidAmount changes (recomputeInstallmentsAndFile: posting, cancellation, correction, advance application) — so a cancellation undoes a carry by itself — and checked and repaired by reconciliation check 7, which walks plans because the rule needs the whole plan.
- Lateness reads the effective due date: status (posting, the 00:05 sweep, reconciliation), aging buckets and days overdue (reports, executive summary, /files agingBucket drill-down, overdue tasks), the cash-flow projection, Banko's expected/missed lists, overdue notices and the interaction-draft figures. A carried remainder is therefore not overdue until the installment it moved to is. Cohort figures keep the contractual dueDate: "due in the period" (executive summary, six-month trend) and Vadeye Göre Aylık Özet's Alınması Gereken / Alınan / Alınamayan, so the client's monthly sketch is unchanged.
- GET /files/:id/plans/active returns, per installment, carriedToSeq, carriedDueDate, carriedOut and carriedIn (minor units), computed by the same function.
- The allocation engine itself is unchanged: TARGETED's WARN_OLDER_OVERDUE_EXISTS still compares contractual dates, so targeting #2 past a carried remainder on #1 still asks for acknowledgement.
Promise: PENDING → KEPT | PARTIALLY_KEPT | BROKEN by the nightly evaluator; → CANCELLED manually.

9. Allocation engine
Pure function. No I/O. The most heavily tested code in the system.

Posting controls (domain collection/controls.ts, checked in postCollection before any write): paidAt is never after today (the İstanbul date) nor before the plan's activation; a date more than BACKDATE_WINDOW_DAYS (default 3) back needs a supervisor (branch manager, accounting, GM) and a reason of at least 10 characters, both kept in the collection.post audit row — a correction's own reason covers it; no collection above COLLECTION_MAX_TRY (default 1.000.000 ₺); a collection agent may bank at most STAFF_OVERPAYMENT_LIMIT_TRY (default 10.000 ₺) of overpayment and may never flag one for refund. Every money input is at most 18 digits of kuruş (DECIMAL(18,2)), so an absurd amount is a validation error, not a database failure.

type AllocationMode =
  | { kind: 'AUTO' }
  | { kind: 'TARGETED'; installmentId: string }
  | { kind: 'MANUAL'; splits: { installmentId: string; amount: bigint }[] };

function allocate(
  amount: bigint,
  installments: InstallmentSnapshot[],
  mode: AllocationMode,
  today: LocalDate,
): Result<AllocationResult, AllocationError>
AUTO (§12.1) — default. Order open installments by (dueDate ASC, seq ASC), fill each remaining amount until exhausted. This produces partial payment (§13), early payment (§14) once overdue items clear, and a remainder on overpayment (§15) as natural consequences rather than special cases.

TARGETED (§12.2) — allocate to the chosen installment up to its remaining; excess falls through to AUTO. If an older overdue installment exists, emit WARN_OLDER_OVERDUE_EXISTS. The UI must show it and require explicit confirmation; the acknowledgement is stored on the collection so the choice is auditable.

MANUAL (§12.3) — reject unless Σ splits === amount exactly (INV-2); reject any split exceeding remaining (INV-3); reject installments outside the file.

Remainder (§15, INV-7) — posting cannot proceed without a disposition:

Disposition	Effect
ADVANCE	CustomerAdvance row (sourceCollectionId = this collection) + ADVANCE_IN ledger entry
REFUND	Same as ADVANCE — banked for refund; the actual Refund requires REFUND_ISSUE permission separately
OFFSET	Banked as ADVANCE, then applied in the same transaction to another ACTIVE file of the same customer (allocations + ADVANCE_APPLIED pair). Both files are locked up front, lower id first; if the target owes less, the rest stays in the advance
9.1 Posting transaction
await prisma.$transaction(async (tx) => {
  // 1. serialise all posting on this file — file row first, then plan
  await tx.$queryRaw`
    SELECT id FROM receivable_files WHERE id = ${fileId}
    FOR NO KEY UPDATE`;
  await tx.$queryRaw`
    SELECT id FROM installment_plans
    WHERE file_id = ${fileId} AND status = 'ACTIVE'
    FOR UPDATE`;

  // 2. re-read installments with current paidAmount
  const snapshot = await readInstallments(tx, fileId);

  // 3. pure domain call
  const result = allocate(amount, snapshot, mode, today);
  if (result.isErr()) throw new DomainError(result.error);

  // 4. writes
  const collection = await tx.collection.create({ ... });
  await tx.collectionAllocation.createMany({ ... });
  await tx.ledgerEntry.create({ ... });
  await applyRemainderDisposition(tx, result.value.remainder, disposition);
  await recomputeInstallmentStatuses(tx, affectedIds, today);
  await recomputeFileStatus(tx, fileId);

  // 5. audit in the SAME transaction (INV-8)
  await tx.auditLog.create({ action: 'collection.post', ... });

  // 6. collect events — emitted AFTER commit, never inside
  pending.push(CollectionPosted({ collectionId, fileId, customerId, amount }));
}, { isolationLevel: 'ReadCommitted', timeout: 10_000 });

pending.forEach(e => events.emit(e));   // post-commit
Isolation READ COMMITTED with the explicit row lock. Contention is per-file, not global.

Lock hierarchy: every transaction that mutates a file's installments or status (posting, cancellation, correction, advance application, plan activation) locks ReceivableFile → ACTIVE InstallmentPlan → Collection, in that order, and never the reverse. Posting writes the file row late (the COMPLETED flip) while cancellation needs it early, so any path that locks the plan before the file deadlocks against the other. The file lock is FOR NO KEY UPDATE, so it doesn't block the FOR KEY SHARE locks that foreign-key checks take (an OFFSET disposition writes a ledger row against another file). Idempotency-Key on the endpoint prevents a double-submitted payment from being recorded twice.

Cancellation (§16) never deletes: sets the three cancellation fields (the only post-posting writes), inserts negated isReversal allocation rows, inserts a REVERSAL ledger entry, recomputes statuses, writes audit. Correction (§17) is cancel + post-new linked by replacesId.

Cancellation refusals (no automated cascades across files; an accountant handles these):
- a down payment (DOWN_PAYMENT_NOT_CANCELLABLE) — undoing it changes the plan (INV-1), which is restructuring;
- a collection funded by an advance (ADVANCE_FUNDED_COLLECTION_NOT_CANCELLABLE) — it would have to refill the advance;
- an overpayment whose banked advance has been applied or refunded in any part (COLLECTION_ADVANCE_IN_USE).
Otherwise cancelling an overpayment voids its untouched advance (CustomerAdvance.voidedAt) and reverses its ADVANCE_IN; voided advances can never be refunded or applied.

Lock order, everywhere: ReceivableFile → ACTIVE InstallmentPlan → Collection → CustomerAdvance. Two files (OFFSET, or a correction that offsets): both locked first, lower id first. Refunds lock only the customer's advances.

10. Plan generation
function generateSchedule(input: {
  totalAmount: bigint; downPayment: bigint;
  planType: 'EQUAL' | 'CUSTOM' | 'HYBRID';
  count: number; intervalType: IntervalType;
  firstDueDate: LocalDate; fixedDueDay?: number;
  customLines?: { dueDate: LocalDate; amount: bigint }[];
}): Result<ScheduleLine[], ScheduleError>
EQUAL (§7.1): floor((total - down) / n), remainder to line 1. CUSTOM (§7.2): lines verbatim; validated ascending dates, positive amounts. HYBRID (§7.3): explicit leading lines, then EQUAL over the balance.

Activation gate (INV-1): the preview (§9) shows the table and the equality check; the endpoint rejects activation when down + Σ lines ≠ total.

Down payment (§10): activating with downPayment > 0 creates a real Collection with isDownPayment = true in the same transaction. Never a display-only field.

11. Domain events
In-process typed emitter. Side effects go to BullMQ. Not event sourcing — the ledger is the source of truth; events are notifications about things that already committed.

export type DomainEvent =
  | { type: 'CollectionPosted';     payload: { collectionId, fileId, customerId, amount, currency } }
  | { type: 'CollectionCancelled';  payload: { collectionId, fileId, customerId, reason } }
  | { type: 'PlanActivated';        payload: { planId, fileId, installmentCount } }
  | { type: 'InstallmentOverdue';   payload: { installmentId, fileId, customerId, daysOverdue, bucket } }
  | { type: 'PromiseGiven';         payload: { promiseId, customerId, promisedAt, amount } }
  | { type: 'PromiseBroken';        payload: { promiseId, customerId } }
  | { type: 'RestructureRequested'; payload: { requestId, fileId, requestedById } }
  | { type: 'RestructureApproved';  payload: { requestId, fileId, newPlanId } }
  | { type: 'LegalCandidateFlagged';payload: { fileId, customerId, overdueDays } }
  | { type: 'FileCompleted';        payload: { fileId, customerId } }
  | { type: 'RiskLevelChanged';     payload: { customerId, from, to, score } }
  | { type: 'RefundIssued';         payload: { refundId, fileId, amount } };
11.1 Rules
Events are emitted after commit, never inside the transaction. An event for a rolled-back transaction is a lie. The service collects pending events and flushes them on success.
Handlers never do work inline. Each handler enqueues a BullMQ job and returns. A slow email must not slow a collection posting.
Every event is persisted to DomainEventLog before dispatch — the debugging trail when a notification goes missing.
Handlers are idempotent. A job may run twice; it must produce the same result.
11.2 CollectionPosted fan-out
events.on('CollectionPosted', async (e) => {
  await riskQueue.add('recompute', { customerId: e.payload.customerId },
    { jobId: `risk:${e.payload.customerId}`, delay: 5_000 });     // debounced
  await notificationQueue.add('collection-receipt', { collectionId: e.payload.collectionId });
  await promiseQueue.add('reevaluate', { customerId: e.payload.customerId });
  await taskQueue.add('close-resolved', { fileId: e.payload.fileId });
  await webhookQueue.add('dispatch', { event: 'CollectionPosted', payload: e.payload });
  realtime.toFile(e.payload.fileId).emit('collection:posted', e.payload);
  realtime.toBranch(branchId).emit('dashboard:invalidate');
});
The jobId on the risk job debounces — ten payments for one customer in a minute trigger one recomputation, not ten.

12. Jobs and scheduling
12.1 Scheduling mechanism
BullMQ repeatable jobs, not node-cron. This matters, so the reasoning is explicit: node-cron fires inside whichever process holds the timer. Run two API instances and the nightly reconciliation runs twice, concurrently, on the same rows. BullMQ repeatable jobs are registered in Redis, dispatched once regardless of how many workers are running, and survive restarts.

If node-cron is preferred for readability, the only safe pattern is: cron fires → enqueues a BullMQ job with a deterministic jobId (recon:2026-09-16) → Redis deduplicates. Cron must never do the work itself. Both approaches are acceptable; doing work directly in node-cron is not.

12.2 Schedule
Queue / job	Schedule	Responsibility
daily-status-sweep	00:05	Roll installment statuses for the new date; update file statuses
aging-task-generator	00:15	Create overdue tasks for newly entered buckets (§21) — an unassigned file's task goes to the branch manager; then the §39 Hukuki takip notices (per file to agent / manager; one nightly digest to Muhasebe)
promise-evaluator	00:20	Evaluate promises past their date (§23)
legal-candidate-flagger	00:25	Flag files past threshold (§26)
risk-recompute-all	00:30	Full risk sweep (§28)
nightly-reconciliation	02:00	See §12.3
forensic	after nightly-reconciliation	One ForensicReport per new ReconciliationFinding (§12.4)
notification-dispatch	hourly	Due today, overdue, promise today, approval pending (§39)
daily-due-reminder	08:30	In-app digests (§39 staff notifications): today's due installments to agents and branch managers, Vadesi geçti, Ödeme sözü bugün, Görev gecikti, and the Muhasebe summaries (client 2026-11-02; was 10:00)
webhook-retry	every 5 min	Retry failed deliveries with backoff (deliver jobs: 3 attempts, exponential from 5 min, then DLQ — §19)
idempotency-gc	03:00	Purge expired idempotency records
backup-verify	weekly	Restore latest dump to scratch DB, assert row counts
report-export	on demand	User-triggered CSV/Excel/PDF generation → MinIO → export:ready
All jobs idempotent and safe to rerun. Retry policy: 3 attempts, exponential backoff, dead-letter queue with alerting.
Implementation: every queue is created with DEFAULT_JOB_OPTIONS (attempts 3, exponential backoff from 30 s, completed jobs kept 7 days, failed jobs kept). Every failed attempt increments job_failures_total{queue}; a job that exhausts its attempts is copied to the dead-letter queue (jobId dlq-<queue>-<jobId>) with its data and reason, increments jobs_dead_lettered_total{queue} and logs a fatal alert=JOB_DEAD_LETTERED line. notification-dispatch runs hourly (0 * * * *).

12.3 Nightly reconciliation — the safety net
The single most important job. Independently recomputes from immutable source data and compares against every cache:

-- per installment: allocations must equal cached paidAmount
SELECT i.id, i.paid_amount AS cached,
       COALESCE(SUM(ca.amount), 0) AS actual
FROM installments i
LEFT JOIN collection_allocations ca ON ca.installment_id = i.id
GROUP BY i.id, i.paid_amount
HAVING i.paid_amount <> COALESCE(SUM(ca.amount), 0);
Checks performed:

Installment.paidAmount vs sum of allocations.
Per collection: allocations sum equals collection amount (INV-2), cancelled collections net to zero.
Per file: ledger debits minus credits equals derived open balance.
Every active plan: down + Σ installments = file total (INV-1).
Exactly one ACTIVE plan per file (INV-5).
CustomerAdvance.usedAmount never exceeds amount.
Installment status matches the derivation function.
Any mismatch: do not auto-repair. Write a ReconciliationFinding, emit a Prometheus metric, alert immediately. A silent auto-fix destroys the evidence of the bug that caused it. Statuses are the one exception — those are recomputed, since they legitimately change with the date.
Implementation notes. INV-2 is checked as: amount = Σ allocations + Σ advances banked from the collection (an overpayment's remainder). Down payments (Collection.isDownPayment) are real collections with, by design, zero allocations — installments only cover totalAmount − downPayment — so the INV-2 check expects 0 allocated for them rather than their amount (a down payment that did get allocations is still caught). The file-balance check follows the §5 ledger conventions (customer-level entries excluded) and reads the debt from the ledger's own DEBT line — ΣDEBT − (credits − reversals of credits) — not from ReceivableFile.totalAmount, so a missing or wrong DEBT line is itself a mismatch. The advance check also flags a voided advance with any usage. "Exactly one ACTIVE plan": an ACTIVE file must have exactly one, a DRAFT file none, any file at most one (the partial unique index already prevents a second); COMPLETED / WRITTEN_OFF / CANCELLED files may keep their last plan ACTIVE. The status check recomputes deriveInstallmentStatus for every installment of an ACTIVE plan with the same inputs as posting (first allocation date = earliest paidAt of non-reversal allocations on non-cancelled collections), records each mismatch, then repairs it with a compare-and-swap on the status and paidAmount it read. Metrics: reconciliation_mismatches_total{check} (counter; alert on any increase) and reconciliation_last_run_timestamp_seconds (dead-man's switch), served by the worker at :METRICS_PORT/metrics on the internal network. One 'fatal' log line with alert = RECONCILIATION_MISMATCH per run that finds anything.

12.4 Adli Muhasebe — forensic follow-up of reconciliation findings (client, 2026-10)
A finding says that the books disagree; Adli Muhasebe says how they came to. For every ReconciliationFinding it writes one ForensicReport. It never repairs, posts, cancels or edits anything: §12.3's "do not auto-repair" holds, and a person resolves the finding.

Trigger. After nightly-reconciliation completes, the worker enqueues one job per finding without a report on the forensic queue (jobId forensic-<findingId>, so a finding is investigated once however often the hook fires; a finding the hook never reached is picked up the next night, while a job that used up its retries is dead-lettered like any other, §12.2, for an operator to look at). Job: forensic.service runForensicForFinding.

Investigation scope (AgentScope SYSTEM). The job acts for no user. Its scope is derived from the finding alone: the finding's customer (resolved through Installment → plan → file, Collection, ReceivableFile, InstallmentPlan or CustomerAdvance) and that customer's files. Every read is confined to it; an id outside it is refused (OUT_OF_SCOPE) rather than looked up. Reads only — the code path holds no write except the final ForensicReport insert.

Step 1 — deterministic rules, always (domain forensic/, pure, tested). Inputs are the scope's collections (with allocations), installments, advances and ledger entries.
- Chain replay: collection replacement chains (replacesId, with forks, cycles and links to missing rows reported) and ledger reversal chains (reversesId grouped by sourceType/sourceId).
- CANCEL_REPOST_SAME_USER: a collection cancelled by user U, and another collection on the same file posted by U within FORENSIC_REPOST_WINDOW_MINUTES (default 30) of the cancellation that is not its formal correction (replacesId). A correction (§17) is cancel + re-post in one transaction and is never flagged by this rule; the pattern it catches is the one that bypasses the correction's linkage.
- PERIOD_SHIFT_REPOST: a re-post (formal correction or unlinked re-post) whose paidAt falls in a different calendar month from the original's — the payment moved between periods.
- REPLACEMENT_AMOUNT_CHANGE: a re-post whose kuruş amount (or currency) differs from the original's.
- ALLOCATION_DRIFT: a live collection whose allocations + banked advances ≠ its amount (0 for a down payment, INV-2); a cancelled collection whose allocations do not net to zero or whose banked advance was not voided; an installment whose paidAmount ≠ Σ its allocations; an advance used beyond its amount.
- LEDGER_REVERSAL_ANOMALY: a reversal of a missing entry, an entry reversed twice, a reversal that does not mirror its original (debit ↔ credit, currency), a cancelled collection whose COLLECTION credit was never reversed, a live collection whose credit was.
The hits are stored as ruleFlags with rulesVersion, whether or not AI is enabled.

Step 2 — the AI narrative, only with AI_FORENSICS_ENABLED=true (default false). A Claude tool-use loop (ai/forensicAgent.ts, @anthropic-ai/sdk, model AI_FORENSICS_MODEL) receives the finding and the rule hits, may call get_finding, get_collection_chain, get_ledger_chain and get_audit_trail (by entity or by requestId), and ends by calling submit_report (summary, root-cause category, confidence, correlated request ids, evidence ids). Hard budgets: AI_FORENSICS_MAX_STEPS model calls and AI_FORENSICS_MAX_TOKENS input+output tokens per finding; on exhaustion the report is written with the deterministic flags and aiStatus BUDGET_EXHAUSTED. INSTALLMENT_STATUS findings, and findings whose record no longer resolves to a customer, get no AI step (aiStatus SKIPPED): §12.3 already recomputed them, so they are cache staleness, not a money question. A transient provider error (429, 5xx, connection) fails the job so BullMQ retries it; only the last attempt writes the report with aiStatus FAILED.

KVKK field allowlist (open question Q9 still applies to egress, hence the separate flag). Only these leave the database for the model: UUIDs, kuruş amounts (minor-unit strings), currency codes, calendar dates and timestamps, enum values (payment method, ledger entry type, check name, posting mode), financial audit action keys (FINANCIAL_AUDIT_ACTIONS only), counts, staff user ids (pseudonymous; never names) and request ids in UUID form. Never: names, phone, TCKN/VKN, e-mail, address, Collection.description, cancellationNote, LedgerEntry.description, AuditLog.note / reason / ip / userAgent, non-financial audit actions (customer.update and the like carry names and phones), receiptNo, document contents. Enforced twice: the repositories select only allowlisted columns, and every tool result is parsed through the shared forensic schemas (shared/schemas/forensic.ts), which are .strict() — an unexpected key fails the tool call closed instead of reaching the model. X-Request-Id is client-supplied (requestId middleware) and may carry anything, so a request id that is not a UUID is withheld (null, requestIdWithheld: true).

ForensicReport. One row per finding (unique findingId, FK to ReconciliationFinding with ON DELETE RESTRICT, so the evidence cannot be deleted from under its report). Append-only like audit_logs (INV-9 pattern): a trigger raises on UPDATE or DELETE and UPDATE/DELETE are revoked from app_user. Columns: rulesVersion, ruleFlags, aiStatus (DISABLED | SKIPPED | COMPLETED | NO_REPORT | BUDGET_EXHAUSTED | FAILED), narrative, rootCause, confidence, correlatedRequestIds, evidence, modelId, promptVersion, inputTokens, outputTokens, steps, createdAt. A concurrent duplicate insert loses on the unique key and the existing row is returned. Not an audit_logs action: the report is a system record and is itself immutable evidence.

Read: GET /reconciliation/findings/:findingId/forensic-report (auth → rate limit → RBAC VIEW_FORENSIC_REPORT: GENERAL_MANAGER (ACCOUNTING until 2026-11-02) → Zod, checked again in forensic.service) returns the allowlisted finding view and its report; 404 NOT_FOUND while none exists (or the finding is unknown).

13. RBAC
Two levels. Role grants the baseline (§34); Permission grants individual sensitive operations (§35) per user on top of the role. A GENERAL_MANAGER cannot write off debt until someone grants DEBT_WRITE_OFF — and that grant is itself audited. Default grants (client decisions 2026-10 and 2026-11-01) are a per-role table (shared PERMISSION_DEFAULT_ROLES, a subset of PERMISSION_ELIGIBLE_ROLES): ACCOUNTING its six (DEBT_REDUCE, DEBT_WRITE_OFF, COLLECTION_CANCEL, REFUND_ISSUE, DUE_DATE_CHANGE, FILE_CLOSE — it requests changes, never approves them), GENERAL_MANAGER every permission including the three *_APPROVE grants, BRANCH_MANAGER DUE_DATE_CHANGE_APPROVE, COLLECTION_AGENT none. Creating a user or changing a role with grantRoleDefaults: true (the admin screen's "Bu rolün tüm özel yetkilerini ver", ticked by default; omitted = false on the wire) grants them in the same transaction, each audited as permission.grant; a create with defaults also passes MANAGE_USER_SECURITY in the service. The admin DTO carries missingPermissions (a default of the role, not held or expired) — the "Eksik yetki" badge — and POST /admin/users/:userId/permissions/grant-missing {reason} (MANAGE_USER_SECURITY, idempotent, row-locked, a no-op when nothing is missing) tops them up. Individual revoke is unchanged. Defence in depth: every financial mutation also authorizes in its service through authorizeOperation — createCustomer (CREATE_CUSTOMER), updateCustomer (REASSIGN_CUSTOMER / EDIT_CUSTOMER_IDENTITY when those fields change), createFile (CREATE_FILE), createPlan / activatePlan (MANAGE_PLAN for a first plan, REPLACE_PLAN otherwise; the route lets either through — rbacAnyMiddleware — because only the service knows which applies), createInteraction / createPromise / editPromise / cancelPromise / createTask (ADD_INTERACTION), updateTask (WORK_OWN_TASK for starting / completing one's own task, ADD_INTERACTION for anything else), customer branch access (MANAGE_CUSTOMER_BRANCH_ACCESS), the forensic report (VIEW_FORENSIC_REPORT), postCollection (POST_COLLECTION), cancelCollection / correctCollection (CANCEL_COLLECTION), issueRefund (ISSUE_REFUND), applyAdvance and the OFFSET disposition (APPLY_ADVANCE), cancelFile (CANCEL_FILE / CLOSE_FILE) — so a script or job calling a service cannot skip the route's rule.

13.1 Data scope
Role	Scope
COLLECTION_AGENT	Files assigned to them, within their branch
BRANCH_MANAGER	All files in their branch
ACCOUNTING	All branches, financial data; no restructuring approval
GENERAL_MANAGER	All branches, all data
SYSTEM_ADMIN	Users, roles, settings — no financial data access
Scope is enforced in the repository layer, not the route. Every repository function requires an AuthContext parameter and applies the branch/assignment predicate. It is not optional, so it cannot be forgotten.
Assignment: a customer or file may only be assigned to an active COLLECTION_AGENT or BRANCH_MANAGER of that record's own branch (services/assignee.util.ts), on create and on any update that touches branch or assignee. Agents and branch managers can only create in their own branch, so they can only assign within it.

Customer identity & single-branch rule (client, 2026-10). A person is registered once. T.C. Kimlik No, Vergi No and the primary phone each identify at most one live customer (deletedAt IS NULL) — enforced by partial unique indexes on nationalIdIdx, taxNoIdx and customer_phone_key(phone) (migration 20261012150000_customer_identity_uniqueness). The phone is compared by number, not spelling: customer_phone_key() (SQL) and domain phoneKey() (its twin, checked against each other in customer-identity.routes.test) map "0532 123 45 67", "+90 532 123 45 67", "0090…" and "5321234567" to "+905321234567"; Zod accepts only digits, spaces, ( ) - . and one leading +, 10–15 digits. phoneAlt and the passport number are not unique. customer.service looks the identifiers up before writing and answers 409 CUSTOMER_ALREADY_EXISTS with details { field, customerNo, homeBranchName, customerId } — customerId only when the caller can already open that profile; never the other customer's name or numbers. A registration racing another for the same person loses on the unique index and gets the same 409. Each refusal is a security event (customer.duplicate_blocked, "Mükerrer Müşteri Engellendi"): it confirms that a person is a patient somewhere, so probing shows up.

Home branch and branch access. Customer.branchId is the customer's home branch. When the patient walks into another branch, that branch cannot register them again; the GENERAL_MANAGER grants it access (ACCOUNTING until 2026-11-02, see §13.2 Muhasebe) to the existing profile instead (CustomerBranchAccess: branchId, optional assignedUserId of that branch, reason, grantedBy/At; revokedAt/By/revokeReason). Workflow:
1. Branch B tries to register the patient → 409 naming the customer number and home branch; the form tells the user to ask the Genel Müdür, quoting the customer number.
2. The GM opens the customer (all branches) → Şube Erişimi → Şubeye Erişim Ver: branch, optionally the B agent who will work the patient, and a reason. POST /customers/:id/branch-access (auth → rate limit → RBAC MANAGE_CUSTOMER_BRANCH_ACCESS → idempotency → Zod). Refused for the home branch (422 BRANCH_ACCESS_HOME_BRANCH), an inactive branch (422 BRANCH_INACTIVE), a branch already holding an active grant (409 BRANCH_ACCESS_ALREADY_GRANTED) or an assignee outside that branch (422 ASSIGNEE_NOT_IN_BRANCH). Audited in the same transaction (customer.branch_access.grant, the reason as note).
3. Branch B now sees the profile (its manager always; an agent when the grant names them — the same branch/assignee pair as the home record) and opens its own receivable file there. Files stay where they are opened: A sees only A's files, B only B's (fileScopeFilter is unchanged); customer-level records (interactions, promises, documents) are shared with the profile.
4. Branch B may correct the profile (phone, address) but not move its home branch or assignee (403 SHARED_CUSTOMER_HOME_LOCKED); only the home branch or the GM can (REASSIGN_CUSTOMER — not ACCOUNTING).
5. Revoke: POST /customers/:id/branch-access/:accessId/revoke with a reason (same middleware chain). Refused while B still has a DRAFT or ACTIVE file for the customer (422 BRANCH_ACCESS_IN_USE) — close or cancel those first; a second revoke is 409 BRANCH_ACCESS_ALREADY_REVOKED. Audited (customer.branch_access.revoke).
Transfer instead of share: the GM may still move the home branch (PATCH branchId); an active grant for the new home branch is then revoked in the same transaction ("Home branch moved to this branch"). The old home branch keeps its files but loses the profile, so share rather than transfer while it has open files.
Files: a receivable file opens only in the home branch or an actively granted branch — for every role, the GM included (422 CUSTOMER_BRANCH_NOT_AUTHORIZED): their override is the grant, on the record, not a file quietly opened elsewhere. Pure decisions in domain customer/ (decideBranchAccessGrant, decideBranchAccessRevoke, isFileBranchAuthorized). Concurrency: grant and revoke lock the customer row FOR UPDATE; createFile holds it FOR SHARE while it checks the branch, so a revoke never lands between that check and the insert; a partial unique index allows one active grant per (customer, branch). Grants are never deleted or rewritten (trigger customer_branch_access_guard; a revoke only stamps revokedAt), and a branch that ever held one is never deleted (BRANCH_NOT_EMPTY). GET /customers/:id/branch-access lists the home branch and active grants to anyone who can open the profile; ACCOUNTING and GM also see revoked ones.

function scopeFilter(ctx: AuthContext): Prisma.ReceivableFileWhereInput {
  switch (ctx.role) {
    case 'COLLECTION_AGENT': return { branchId: ctx.branchId!, assignedUserId: ctx.userId };
    case 'BRANCH_MANAGER':   return { branchId: ctx.branchId! };
    case 'ACCOUNTING':
    case 'GENERAL_MANAGER':  return {};
    case 'SYSTEM_ADMIN':     throw new ForbiddenError('no financial access');
  }
}
13.2 Operation matrix (§34, §35)
Operation	AGENT	BR.MGR	ACCT	GM	ADMIN
View file / statement	own	branch	✔	✔	✘
Create customer (CREATE_CUSTOMER)	own	branch	✘	✔	✘
Edit contact details (phone, e-mail, address, notes, communication preferences)	own	branch	✔	✔	✘
Change a customer's home branch / Sorumlu Personel (REASSIGN_CUSTOMER)	own branch	branch	✘	✔	✘
Edit customer identity (type, full name, TCKN, passport, tax number)	✘	✘	✔	✔	✘
Create file and its first installment plan, edit draft plans (CREATE_FILE, MANAGE_PLAN)	✔	✔	✘	✔	✘
Replace or re-activate a plan (file already has / had an activated plan)	✘	✘	✔	✔	✘
Post collection	✔	✔	✔	✔	✘
Add interaction; take / edit / cancel a promise; create / cancel / reassign a task (ADD_INTERACTION)	✔	✔	✘	✔	✘
Start / complete a task assigned to oneself (WORK_OWN_TASK)	✔	✔	✔	✔	✘
Read interactions, promises, tasks	own	branch	✔	✔	✘
Dashboard, reports, report export	✔	✔	✔	✔	✘
Request restructuring	✔	✔	✘	✔	✘
Approve restructuring	✘	✘	✘	PERM	✘
Cancel / correct collection	✘	✘	PERM	PERM	✘
Issue refund	✘	✘	PERM	PERM	✘
Apply customer advance (incl. the OFFSET remainder option when posting)	✘	✘	✔	✔	✘
Request vade değiştirme / borç azaltma / borç silme (§13.3)	PERM	PERM	PERM	PERM	✘
Approve vade değiştirme (§13.3)	✘	PERM (own branch)	✘	PERM	✘
Approve borç azaltma / borç silme (§13.3)	✘	✘	✘	PERM	✘
System settings (Sistem Ayarları)	✘	✘	✘	✘	✔
Transfer to legal	✘	✘	✘	PERM	✘
Cancel file — DRAFT	✘	✘	✔	✔	✘
Cancel file — ACTIVE (no live collections)	✘	✘	PERM	PERM	✘
Manage users / settings	✘	✘	✘	✘	✔
Grant/revoke permission, reset another user's password, change role/branch	✘	✘	✘	✘	✔
Remote logout (list / terminate a user's sessions)	✘	✘	✘	✔ (not a SYSTEM_ADMIN's)	✔
View financial audit trail	✘	✘	✘	✔	✔ (customer names withheld)
Manage branches (Şube Yönetimi: create, rename, delete an empty branch)	✘	✘	✘	✔	✔
Grant / revoke a branch's access to a customer (§13.1)	✘	✘	✘	✔	✘
View a finding's forensic report (Adli Muhasebe, §12.4)	✘	✘	✘	✔	✘
User management (Kullanıcılar, SYSTEM_ADMIN): list, create (one-time temporary password, mustChangePassword), correct name and/or sign-in email (PATCH /admin/users/:userId, MANAGE_USERS; email unique case-insensitively; sessions kept — neither is a credential), deactivate / reactivate (sessions revoked on deactivate), and change role and/or branch (POST /admin/users/:userId/access, MANAGE_USER_SECURITY). Password reset for a locked-out user (POST /admin/users/:userId/password-reset, MANAGE_USER_SECURITY): never on one's own account; a new random temporary password (Argon2id, mustChangePassword) returned once — the idempotency replay cache holds it encrypted, as on create; every session ended and sockets cut; the per-account login limiter cleared; user.password_reset audited without the secret. A role/branch change is never on one's own account, is refused (422 USER_HAS_OPEN_ASSIGNMENTS) while an agent or branch manager leaving their branch or becoming non-assignable still holds DRAFT/ACTIVE files, live customers, active branch-access grants or open tasks (reassign first — §13.1 assignment rule), revokes the permissions the new role may not hold, ends every session (an access token carries role and branch for 15 minutes) and writes user.role_change (old/new role and branch) plus a permission.revoke row per dropped grant, all in one transaction.
Branch staff vs. financial changes (client decision, 2026-10-29): COLLECTION_AGENT and BRANCH_MANAGER do the branch's day-to-day work — customers and their contact details, files and their first plan, collections, interactions and promises, dashboard and reports. Every financial change — cancelling or correcting a collection, refunds, applying an advance, cancelling a file in any status, replacing or re-activating a plan, and a customer's identity fields — is ACCOUNTING's or the GENERAL_MANAGER's. (Due-date changes, debt reduction and write-off left this rule on 2026-11-01: they are change requests, §13.3.) Role eligibility is checked before the grant, so a special permission a branch manager held from before (COLLECTION_CANCEL, FILE_CLOSE) has no effect; the admin screen marks such rows "Etkisiz" and lets them be revoked. State-dependent rules are checked in the service through the same path as rbacMiddleware (authorizeOperation: 403 with the denial reason, PERMISSION_DENIED security event): REPLACE_PLAN in plan.service (a file whose status is ACTIVE/COMPLETED/WRITTEN_OFF or that has any plan with activatedAt set), EDIT_CUSTOMER_IDENTITY in customer.service (only fields whose value actually changes — identity numbers compared through their blind index; supplying a missing number is a change), CLOSE_FILE in fileLifecycle.service, APPLY_ADVANCE for an OFFSET remainder in collection.service.
Muhasebe (ACCOUNTING) — every right and its source (client rule 2026-11-02: ACCOUNTING keeps ONLY what the spec or an explicit client decision gives it). Spec §34 Muhasebe: "Tahsilat kontrolü", "Kasa / banka işlemleri", "Ekstre", "Finansal raporlar"; §35 the special permissions; §34 gives approvals to the Genel Yönetici.
Right (operation)	Source
View files, plans, collections, customers, notes, promises, tasks — read-only (VIEW_FILE, VIEW_CHANGE_REQUESTS)	§34 Tahsilat kontrolü
Ekstre and its PDF / Excel export (VIEW_STATEMENT)	§34 Ekstre
Dashboard, reports, report export (VIEW_DASHBOARD, VIEW_REPORTS, EXPORT_REPORT)	§34 Finansal raporlar
Post a collection (POST_COLLECTION)	§34 Kasa / banka işlemleri
Cancel / correct a collection (CANCEL_COLLECTION + COLLECTION_CANCEL)	client 2026-10-29, §35 tahsilat iptali
Issue a refund (ISSUE_REFUND + REFUND_ISSUE)	client 2026-10-29, §35 iade
Cancel an ACTIVE file (CLOSE_FILE + FILE_CLOSE)	client 2026-10-29, §35 dosya kapatma
Cancel a file in any status (CANCEL_FILE)	client 2026-10-29
Replace / re-activate a plan (REPLACE_PLAN)	client 2026-10-29
Apply a customer advance (APPLY_ADVANCE)	client 2026-10-29
Edit a customer's identity fields (EDIT_CUSTOMER_IDENTITY)	client 2026-10-29
Request vade değiştirme / borç azaltma / borç silme (REQUEST_* + DUE_DATE_CHANGE / DEBT_REDUCE / DEBT_WRITE_OFF)	client 2026-11-01, §35 vade değiştirme / borç azaltma / borç silme
Start / complete a task assigned to them (WORK_OWN_TASK)	client 2026-11-02 (Part A)
Own notifications; the daily / nightly Muhasebe digests (VIEW_OWN_NOTIFICATIONS)	§39; client 2026-11-02 (§34 Tahsilat kontrolü)
Not Muhasebe's: approving borç azaltma / borç silme / vade, requesting a restructuring (§34: approvals are the Genel Yönetici's; restructuring is branch work). Removed 2026-11-02 (neither spec nor client — the GENERAL_MANAGER keeps each): creating customers (CREATE_CUSTOMER), new files and first / draft plans (CREATE_FILE, MANAGE_PLAN), interactions and taking / editing / cancelling promises and tasks (ADD_INTERACTION), the forensic report (VIEW_FORENSIC_REPORT), customer branch access (MANAGE_CUSTOMER_BRANCH_ACCESS), moving a customer's home branch or Sorumlu Personel (REASSIGN_CUSTOMER). Each is refused at the route and again in its service; the web hides the matching buttons. Records Muhasebe users created earlier are untouched.
Awaiting client confirmation (unchanged until then): (1) Muhasebe's all-branches data scope (§13.1 fileScopeFilter / customerScopeFilter, lookup.service seesAllBranches) — §34 does not say "all branches" for Muhasebe; (2) Muhasebe correcting a customer's contact details (PATCH /customers/:id without identity, branch or assignee changes) — kept because identity editing (client 2026-10-29) goes through the same form, but neither the spec nor a decision names it.
PERM = role eligible and explicit permission granted. MANAGE_USER_SECURITY (permission grants/revokes, role/branch changes, password resets) is SYSTEM_ADMIN only. An admin can never target their own account with them, and a permission can only be granted to a role the matrix lets use it. Every user-management action requires a stated reason, recorded in the audit row.

13.3 Change requests — vade değiştirme, borç azaltma, borç silme (client decision, 2026-11-01)
Spec §25 pattern ("talep oluşturur / Yetkili yönetici: Onayla / Reddet"), §34, §35. Supersedes the 2026-10-29 rule for these three operations: grants decide, not hard-coded roles. Requesting needs DUE_DATE_CHANGE / DEBT_REDUCE / DEBT_WRITE_OFF (any financial role may be granted it; a request moves no money). Approving needs DUE_DATE_CHANGE_APPROVE (BRANCH_MANAGER — own branch via §13.1 scope — and GENERAL_MANAGER, §34 "Belirli vade değişikliklerini onaylama"), DEBT_REDUCE_APPROVE and DEBT_WRITE_OFF_APPROVE (GENERAL_MANAGER, §34 "Borç azaltma onayı"; the spec names no approver for borç silme — it follows borç azaltma). Authorized at the route (the kind comes from the body on create, from the stored request on a decision) and again in changeRequest.service.
Someone must be able to approve it (§34 Genel Yönetici = approver; client 2026-11-02): a request that needs approval (NEEDS_APPROVAL) is refused with 409 NO_APPROVER_AVAILABLE ("Bu talebi onaylayabilecek yetkili bulunmuyor. Sistem Yöneticisinden onay yetkisi tanımlamasını isteyin."), nothing written, when no active user other than the requester holds the matching approve grant (role eligible, grant live) with a §13.1 scope covering the file — the same set CHANGE_REQUEST_PENDING goes to (findApprovers). A change applied at once (requester approves it, or a vade move within the free days) is never blocked. GET /files/:id/change-requests/approvers (any REQUEST_* operation) returns, per kind the caller may request, { requesterIsApprover, approverAvailable }: the file's "İşlemler" menu labels the action "Vade Değişikliği" / "Borç Azaltma" / "Borç Silme" for a holder of the matching approve grant and "… Talebi" for everyone else, and the dialog shows the warning and blocks Gönder while the request would need approval.
Endpoints: POST /files/:id/change-requests/preview (read-only, §9), POST /files/:id/change-requests (password; write-off also confirmFileNo), GET /change-requests (?status, kind, branchId, actionable), GET /change-requests/count, GET /change-requests/:id (snapshot plus what approving would do now), GET /files/:id/change-requests, POST /change-requests/:id/approve (password; write-off confirmFileNo), /reject (decisionNote ≥ 5, no password), /cancel (requester only). GET/PUT /admin/settings (SYSTEM_ADMIN, audited settings.update).
Rules: one PENDING request per file (409 PENDING_REQUEST_EXISTS; partial unique index ChangeRequest_one_pending_per_file); only ACTIVE files (409 FILE_NOT_ACTIVE); legal follow-up (legalStatus TRANSFERRED / IN_PROCEEDINGS) never blocks (§41.14) — flagged in the snapshot and audit rows; invalid proposals → 400 (REDUCTION_EXCEEDS_BALANCE, DUE_DATE_IN_PAST, FILE_NO_MISMATCH…). Auto-apply in the same transaction when the requester holds the approve grant ("Talep eden onay yetkilisidir") or a vade change moves every changed line earlier or later by at most DUE_DATE_CHANGE_FREE_DAYS (SystemSetting, default 0). There is no amount limit: every reduction / write-off goes to approval. A requester never decides its own request (403 SELF_APPROVAL_FORBIDDEN); Yapılandırma (RESTRUCTURE, reserved) will be four-eyes even for an approver (SELF_APPROVAL_ALLOWED).
Approval runs under the file → plan → request locks and re-validates against the current file: a vade change drops lines paid since, a reduction must still fit, a write-off takes the balance open then (and the ledger must agree, LEDGER_MISMATCH otherwise). File no longer ACTIVE, base plan replaced, or nothing left to apply → the request is STALE (committed, audited, requester notified) and the answer is 409 REQUEST_STALE. Collections are never blocked by a pending request. A file that leaves ACTIVE (paid off, cancelled) or whose plan a collection reversal replaces marks its pending request STALE at once.
Applying never edits a plan (§24): the plan in force becomes SUPERSEDED and a new ACTIVE version (changeKind, changeReason, changedById = approver, changeRequestId) holds only the open amounts — on their effective (Devreden Bakiye) dates, same seq, sourceInstallmentId → the previous line. Reduction: BACKWARD (default) or PROPORTIONAL (floor shares, rounding kuruş on the last line); a reduction of the whole balance leaves an empty version and the file COMPLETED. Write-off: an empty version, file WRITTEN_OFF, pending promises and open tasks cancelled. Reduction / write-off book a DISCOUNT / WRITE_OFF credit sourced from a DebtAdjustment (changeRequestId, fromPlanId, toPlanId, ledgerEntryId). Generalised INV-1: downPayment + Σ paid on superseded versions + Σ active installments + Σ reductions + Σ write-offs = totalAmount.
Collection cancel after a change (§16): allocations on a superseded version are reversed there (paid cache recomputed) and the amount is owed again on a new COLLECTION_REVERSAL version — added to the same installment (by seq) when it is still open, else as its own line due today or on its original due date if later; a COMPLETED file reopens; plan.collection_reversal audited with old and new lines. A WRITTEN_OFF file's collections cannot be cancelled (FILE_WRITTEN_OFF).
Audit rows: change_request.create / auto_apply / approve (old and new lines + totals, requested vs applied amount) / reject / cancel / stale, each with IP and user agent. Notifications (§39): CHANGE_REQUEST_PENDING to every active holder of the matching approve grant whose scope covers the file ("Onay bekleyen işlem: <tür> – <dosya no>"); CHANGE_REQUEST_DECIDED to the requester (approved, rejected, stale).
Reconciliation adds: WRITTEN_OFF_BALANCE checks the installments as well as the ledger; SUPERSEDED_PLAN_SUCCESSOR, APPROVED_REQUEST_RESULT, SINGLE_PENDING_REQUEST. Ekstre lines for the three changes carry talep eden, onaylayan and gerekçe (GET /statements/export, PDF / Excel); Borç Azaltma / Silme Raporu: GET /reports/debt-adjustments and report export DEBT_ADJUSTMENTS.

14. Audit system
Audit is written inside the business transaction (INV-8). If the transaction rolls back so does the audit row; if it commits the audit row is guaranteed present. No post-hoc logging, no middleware-only auditing, no fire-and-forget.

Captured: timestamp, user, action key, entity type and id, old value, new value (JSON diff of changed fields only), IP, user agent, requestId, note.

List filters (Müşteriler, Alacak Dosyaları, Tahsilatlar, Görevler, Ödeme Sözleri): optional branchId, dateFrom, dateTo (YYYY-MM-DD, whole days, inclusive) on every list (shared listFilterFields). Dates: customers createdAt and files openedAt by İstanbul calendar day; collections paidAt, tasks dueDate and promises promisedAt are @db.Date columns compared as calendar days. Scope rule: filters are combined with the caller's scope in an AND, never spread over it, so a branchId can only narrow a branch-scoped user's view (§13.1). Dashboard drill-down (the executive summary's charts link to these lists): /files also takes health (ON_TIME | OVERDUE — derived from overdue installments on the active plan, not a file status), agingBucket (EARLY…LEGAL_CANDIDATE via domain bucketDueDateRange, implies OVERDUE) and staffId (assigned agent), plus dueDateFrom/dueDateTo (ACTIVE files whose ACTIVE plan still owes — amount > paidAmount, not CANCELLED — on an installment whose effective due date falls in those days: the month outlook's own predicate); /collections takes staffId (who posted). They use the executive summary's own definitions, so a segment opens exactly the records it counts.

Financial audit screen (Güvenlik & Denetim › Finansal Denetim): GET /admin/financial-audit (auth → rate limit → RBAC VIEW_FINANCIAL_AUDIT → Zod), SYSTEM_ADMIN and GENERAL_MANAGER, read-only. It lists the actions that move money or debt (shared FINANCIAL_AUDIT_ACTIONS: file.create, file.cancel, plan.activate, collection.post / cancel / correct, refund.issue, advance.apply, ledger.debt_backfill), newest first, filtered by action, user and whole İstanbul calendar days. One raw-SQL pass (audit.repository) picks a page of audit rows, then resolves each to its file, customer and actor. The pure domain function presentFinancialAuditRow reads each action's newValue shape into an amount (bigint kuruş; the backfill's lira decimal is converted exactly), reason and details; a malformed historical row yields nulls instead of failing the page. SYSTEM_ADMIN sees the customer number but not the name (§13.2). GET /admin/financial-audit/actors lists the users who appear in the trail, for the user filter. The down payment taken at plan activation is recorded in the plan.activate row (downPayment, downPaymentCollectionId), not as a separate collection.post.

Immutability enforced in the database, not by convention:

REVOKE UPDATE, DELETE ON audit_logs FROM app_user;

CREATE OR REPLACE FUNCTION audit_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_immutable();
Always audited: collection post/cancel, refund, plan activation, restructuring request/approve/reject, change requests (create, auto-apply, approve, reject, cancel, stale), collection reversal onto a new plan version, legal transfer, file close, permission grant/revoke, role change, settings change, document upload and download, login success/failure, session revocation, failed authorization attempts.

Retention: 10 years, partitioned monthly, older partitions moved to cold storage. Never purged by application code.

14.1 Security audit
Separate from the financial audit trail, surfaced on an admin screen: failed logins by account and IP, permission denials, unusual access patterns (a user viewing far more customer records than their daily median), document downloads outside business hours, refresh-token reuse detections. Each rule emits a Prometheus metric and can raise an alert.

15. Risk engine
Risk is computed by a pure function, recomputed nightly and on CollectionPosted, PromiseBroken and RestructureApproved (debounced 5 s).

export function computeRiskScore(input: RiskInput, weights: RiskWeights): RiskResult {
  const f = {
    overdueCount:   clamp01(input.overdueInstallmentCount / weights.overdueCountNorm),
    avgOverdueDays: clamp01(input.avgOverdueDays        / weights.overdueDaysNorm),
    brokenPromises: clamp01(input.brokenPromiseCount    / weights.brokenPromiseNorm),
    restructures:   clamp01(input.restructureCount      / weights.restructureNorm),
    staleness:      clamp01(input.daysSinceLastPayment  / weights.stalenessNorm),
  };
  const score = Math.round(
      weights.overdueCount * f.overdueCount + weights.avgOverdueDays * f.avgOverdueDays
    + weights.brokenPromises * f.brokenPromises + weights.restructures * f.restructures
    + weights.staleness * f.staleness);
  return { score, level: levelFor(score, weights.thresholds), factors: f };
}
Proposed defaults, pending client sign-off (§28 lists criteria, no weights): overdue count 25, average overdue days 25, broken promises 20, restructure count 15, staleness 15; thresholds LOW < 25 ≤ MEDIUM < 50 ≤ HIGH < 75 ≤ VERY_HIGH.

Weights live in SystemSetting so tuning needs no release. Every recomputation stores its factor breakdown — when a manager asks why a customer is "Very High", the answer is retrievable, not reverse-engineered. A RiskLevelChanged event fires on transitions and is audited.

16. Reporting and exports
Reports are named raw-SQL functions in repositories/sql/reports/, returning Zod-validated rows. No writes, no ORM query-builder gymnastics.

Report	Spec
Dashboard KPIs (10 indicators, 6 filters)	§4
Customer account statement (running balance)	§19
Financial summary	§29
Collection reports: daily/weekly/monthly, by branch, staff, method, account	§29
Aging report, drill-through per row	§30
30/60/90 cash flow projection	§31
Branch performance	§32
Staff performance (KPI = collected ÷ due)	§33
Dashboard aggregates cached in Redis, 60 s TTL, invalidated on CollectionPosted. Anything heavier is enqueued: the endpoint returns 202 with a job id, the worker generates with ExcelJS or PDFKit, uploads to S3, and the client is notified over Socket.IO with a signed download URL.

Implementation (Sprint 7): POST /reports/exports (auth → 10/hour/user rate limit → RBAC EXPORT_REPORT → idempotency → Zod) resolves the caller's branch/staff scope server-side (an agent's filters are forced to their own branch and self, §13.1), refuses date-ranged reports without a range (422 DATE_RANGE_REQUIRED), enqueues a `generate` job on report-export and returns 202 {jobId}. The worker's processExportJob runs the same repository query as the live report, renders CSV, ExcelJS or PDFKit, stores the file privately at exports/<requesterId>/<jobId>.<ext> (keyed by job id, so two exports never overwrite each other), signs a 5-minute GET URL and emits export:ready {jobId, reportType, format, downloadUrl} to user:<requesterId> only — never to the staff member the report is about. GET /reports/exports/:jobId re-signs the URL on every poll (the one stored in the job result expires); only the requester, ACCOUNTING or GENERAL_MANAGER may poll another user's export.
Executive summary: GET /dashboard/executive (auth → rate limit → RBAC VIEW_DASHBOARD → Zod). GENERAL_MANAGER and ACCOUNTING see every branch. A BRANCH_MANAGER sees only their own branch: the service takes the scope from the token, never the request, and passes it to every raw query (§13.1). One raw-SQL pass (reportsRepository.getExecutiveFigures, GROUPING SETS per branch + total; a branch with no live file — ACTIVE, COMPLETED or WRITTEN_OFF — gets no row, so new or test branches never clutter the comparison) returns the active portfolio — file totals, open balance split into not-yet-overdue (aged by days until due) and overdue (by installment status, aged 1–7 / 8–30 / 31–60 / 61–90 / 90+ days) — and the period figures: non-cancelled cash collected on any file, installments due in the window and what was paid on them. The pure domain module executive/ derives settled = total − open (splitPortfolio; INV-1 guarantees it is never negative, and a breach throws rather than being clamped), basis-point ratios (ratioBps, bigint-exact, null when there is nothing to measure) and the branch ranking (rankBranches: period collection rate, then smaller overdue share, then name). The six-month trend (reportsRepository.getMonthlyTrend) gives, per calendar month up to asOf, the cash collected plus the installments due that month and what has been paid on them. It uses the same rules as the period figures, so with the default month-to-date window the current month equals them exactly. On the dashboard a month bar re-points the Nakit Akışı figures at that month in place (the other bars fade back; "Mevcut Dönem" or a second tap clears it); no extra request is made. Personnel performance (reportsRepository.getPersonnelPerformance) lists every active agent and branch manager in scope (idle ones at zero), plus anyone else with cash or files in it. Each figure uses the definition of the list it links to: cash posted by the person in the period (collections.createdById, as /collections?staffId), and ACTIVE files assigned to them, with those holding an overdue installment (as /files?staffId&health=OVERDUE). Domain rankPersonnel orders by cash, then lower overdue rate, then name.
Vadeye Göre Aylık Özet (client's five-column sketch, 2026-10): GET /reports/monthly-summary (auth → rate limit → RBAC VIEW_REPORTS → Zod), also an export type (MONTHLY_SUMMARY). Per calendar month: Toplam Borçlandırma = Σ totalAmount of files sold that month (month of the file's first plan activation on the İstanbul calendar, openedAt when there is none; DRAFT and CANCELLED files excluded); Alınması Gereken = Σ amount of installments due that month (ACTIVE plan, installment not CANCELLED); Alınan = Σ paidAmount of those same installments, whenever paid; Alınamayan = the difference; Aktif Dosya = distinct files with an installment due that month (each file once on the total row). Collections are not read. The range is widened to whole months by domain wholeMonthRange (max 36), every month appears with zeros, plus a total row; scope as every report (resolveBranchStaffScope; a staff filter means files assigned to that person).
Banko Ekranı (front desk): GET /dashboard/front-desk/expected | collected | missed (auth → rate limit → RBAC VIEW_DASHBOARD → Zod: page, pageSize, window TODAY|WEEK). Scope is §13.1 unchanged — frontDesk.repository applies fileScopeSql(auth), the SQL twin of fileScopeFilter: an agent sees only files assigned to them, a branch manager their branch; the query string cannot widen it. expected: unpaid installments (amount > paidAmount) of ACTIVE plans on ACTIVE files due in [today, today+6] (TODAY: today); missed: the same, due before today, most recent first; collected: non-cancelled, non-advance-funded collections paid in [today−6, today], for an agent only those they posted. Days from domain frontDeskWindow on the İstanbul day. Each list returns a page, its total count and total amount (kuruş); every row carries its file's fileType (Alacak Türü), shown as the Tedavi / Ortodonti badge (web ReceivableTypeBadge, also on /files, the customer's Alacak Dosyaları tab and the file header). Shown on the dashboard to COLLECTION_AGENT (own patients) and BRANCH_MANAGER (branch).

Branch scope in the SQL: every query filters on the file's branch, and also on the Branch row (figures) and the user's branch (personnel roster). A branch manager's total is therefore their branch alone, and no row of another branch is ever read for them. The branch comparison is hidden when scopeBranchId is set.

Month outlook (monthOutlook; reportsRepository.getMonthOutlook, the dashboard's "Aylık Nakit Görünümü" bar chart): always asOf's calendar month and the next one (domain monthOutlookWindow), whatever dateFrom/dateTo say, over the same scope. Three figures: Bu Ay Tahsil Edilen (non-cancelled cash by paidAt from the 1st to asOf, as collectedInPeriod); Bu Ay Geciken (still unpaid on open installments of ACTIVE files whose effective due date (§8.1) fell this month before asOf; today's dues are not late yet); Gelecek Ay Beklenen (still unpaid on open installments of ACTIVE files whose effective due date falls next month). Both installment figures read amount − paidAmount per installment by COALESCE(carriedDueDate, dueDate), so a remainder carried into next month counts there and nothing is counted twice. Every bar opens the records it sums: Bu Ay Tahsil Edilen → /collections (paidAt 1st … asOf); Bu Ay Geciken → /files?dueDateFrom=<1st>&dueDateTo=<asOf − 1> (no link on the 1st, when the window is empty); Gelecek Ay Beklenen → /files?dueDateFrom=<next 1st>&dueDateTo=<next month end> (web lib/drilldown.ts monthOutlookMissedHref / monthOutlookExpectedHref; asserted in executive-month-outlook.routes.test).

Portfolio by Alacak Türü (receivableTypeSplit; the dashboard's "Tedavi / Ortodonti Dağılımı" ring, sky for Tedavi and violet for Ortodonti as on ReceivableTypeBadge): per type, ACTIVE file count, Σ totalAmount and the open balance of their ACTIVE plans. Computed in the same getExecutiveFigures pass (FILTER on f.type), so it shares the snapshot and the scope — a branch manager sees their branch alone. Each slice (the ring and its legend rows) opens /files?status=ACTIVE&type=<TEDAVI|ORTODONTI> — the active files it counts; /files takes type (Alacak Türü) as a filter, shown as a removable "Tür: …" chip. Domain splitByReceivableType adds each slice's share of the open balance (basis points, null when nothing is open) and throws if the slices do not add up to the portfolio total exactly (e.g. a new ReceivableType the query does not split on).

Cached 60 s under dashboard:v1:<branchId|ALL>:executive:v5:*. Each scope has its own entry, so a branch manager is never served the all-branches payload. The existing per-branch and ALL invalidation patterns clear it on CollectionPosted. v5 marks the payload shape (v3: scopeBranchId, personnelPerformance; v4: monthOutlook; v5: receivableTypeSplit).

Filter lookups: GET /lookups/branches and /lookups/staff return the names behind the dashboard/report branch and staff filters, scoped exactly as resolveBranchStaffScope honours those filters (ACCOUNTING/GM all, BRANCH_MANAGER own branch, agent own branch and self; SYSTEM_ADMIN refused). Names only — no contact data.

Report content: every export renders through the shared report columns (@alacak-takip/shared reports/columns.ts — the same definitions the web report table uses): Turkish titles and headers, branch and staff names resolved in the worker instead of ids, amounts in lira instead of raw kuruş, roll-up rows emphasised, rows in a reader's order (by period; branches, staff, methods, accounts, then the total; aging groups youngest to oldest). A metadata row states the period, scope and generation time. PDF: A4 landscape in IBM Plex Sans (@ibm/plex-sans, pinned, OFL; the WOFF build — fontkit cannot subset WOFF2; the PDF standard fonts cannot draw ş ğ ı İ or ₺; Plex digits are equal-width, so amounts align) — a brand band on every page, the title and metadata row, summary cards from shared reports/highlights.ts (computed from the report's own total rows in exact bigint, so a card always equals the table), a table with grouped headers ("Dosya" over its four columns) and the unit in the header ("Aktif Borç (₺)", plain amounts in the cells), bold total rows, the header repeated on every page, and a footer with the KVKK confidentiality notice and "Sayfa n / m". Excel: typed cells — amounts as numbers with a ₺ format (exact below 2^53 kuruş, written as text beyond, never rounded), counts, percentages, dates. The signed download URL names the file ("Yaşlandırma Raporu 2026-09-30.pdf", RFC 6266). The export carries the same payment-method filter as the on-screen collection report.
CSV rules: ";" separators and a decimal comma (a Turkish-locale Excel splits on ";" and reads "405700,00" as a number), units in the header ("Tahsilat Tutarı (₺)"), UTF-8 with BOM (Excel opens Turkish characters correctly), CRLF, RFC 4180 quoting. Formula injection: any text cell starting with = + - @ tab or CR is prefixed with ' unless it is a plain number — a debtor's name such as =HYPERLINK(...) must not execute in the accountant's spreadsheet.

Statement lines are built from LedgerEntry ordered by (entryDate, createdAt) with SUM() OVER for the running balance. Cancelled collections appear alongside their REVERSAL — hiding them would make the statement disagree with the audit trail.

17. Communications
Channel	Adapter	Use
Email	Nodemailer	Statements, receipts, approval requests, internal alerts
SMS	Twilio	Due reminders, overdue notices, promise reminders
WhatsApp	Twilio WhatsApp Business API	Phase 2 (§40)
In-app	Socket.IO	Real-time notifications (§39)
All sends are BullMQ jobs, never inline. Every attempt is recorded with status and provider message id, so "we never told the customer" is an answerable question. Circuit breaker per provider. Template rendering is centralised, Turkish and English, with the customer's language on the customer record.

Consent and regulation: commercial electronic messages in Turkey fall under İYS/ETK rules. Whether debt-collection reminders count as commercial messages is a legal question, not a technical one — the client must get a written answer from their lawyer before automated SMS goes live. The system stores a per-customer consent flag and channel preference regardless, and the sender checks it.

Implementation. comms/ holds one MessageSender interface with three implementations: Nodemailer SMTP (e-mail), Twilio's Messages API over fetch (SMS), and a log sender. COMMS_MODE=log (the default) renders and logs messages masked but never sends them; COMMS_MODE=live requires the SMTP and Twilio settings and the process refuses to start without them. Each live sender sits behind its own circuit breaker (5 consecutive failures → open for 60 s; then one trial call decides), so a provider outage turns into fast, retried job failures instead of stalled workers.
Customer record: preferredLanguage (TR/EN), communicationConsent (explicit opt-in, default false; consentUpdatedAt stamped on every change, audited with the customer update) and channelPreference (SMS/EMAIL).
Messages: COLLECTION_RECEIPT (on CollectionPosted; not for advance-funded or cancelled collections), DUE_REMINDER, OVERDUE_NOTICE and PROMISE_REMINDER (hourly notification-dispatch). Every message is one job whose jobId is its dedupe key (receipt-<collectionId>, due-<installmentId>, …), and one NotificationDeliveryLog row with that key (unique): status, channel, language, masked recipient, provider, provider message id, attempts, error — no message body and no clear-text recipient. The worker skips anything already sent or deliberately skipped, re-checks relevance at send time (a paid installment gets no reminder), checks consent (SKIPPED_NO_CONSENT), picks the preferred channel with the other as fallback, and claims the row atomically before calling the provider — so a job run twice sends once. A failed send is recorded and retried by BullMQ (at-least-once: a worker that dies after the provider accepted may cause one duplicate).
İYS gate: AUTOMATED_DEBTOR_SMS_ENABLED (default false, parsed strictly — "false" is false) blocks SMS for the automated collection messages; e-mail is used if the customer has an address, otherwise SKIPPED_DISABLED. Receipts are transactional and not gated.

18. Files and documents
Private S3-compatible bucket (MinIO on-prem or AWS S3). Never public. Upload goes through the API so that authorization, magic-byte validation, size limits and SHA-256 hashing happen before the object is stored. Downloads issue a 5-minute signed URL after an authorization check, and every issuance writes a DocumentAccess row.
In docker-compose the MinIO API and console are published on 127.0.0.1 only: browsers reach the bucket through Caddy's TLS front (s3.{DOMAIN}), operators reach the console through an SSH tunnel, and nothing reaches it over plain HTTP from the network.

Storage key format: {customerId}/{documentId}.{ext} — never the user-supplied filename. Original name is kept as metadata only.

Upload pipeline (POST /documents). Presigned upload URLs are not used: an earlier implementation let the browser PUT straight to the bucket, which stored any file of any type and size (up to S3's 5 GB) before the API saw it. They were removed, together with the separate "register" step; the only way a document enters the system is streamed through the API:
1. Raw request body = the file; metadata (customerId or fileId, type, fileName, sha256) in the query. Scope (§13.1) is checked before a byte of the body is read.
2. Size cap DOCUMENT_MAX_BYTES (10 MiB, shared with the web client): a Content-Length above it is refused 413 before reading; a chunked or mis-declared body is cut off 413 the moment it crosses the cap, with Connection: close so the rest is never received. The body is buffered only up to the cap and hashed as it streams.
3. Type: extension must be pdf, jpg/jpeg or png; the declared Content-Type must match it; and the file's leading bytes (magic bytes: %PDF-, FF D8 FF, 89 50 4E 47 0D 0A 1A 0A) must say the same. Empty files are refused. Any mismatch is 422 — a renamed executable is not a PDF.
4. The SHA-256 computed while streaming must equal the one the client declared (422 otherwise).
5. Only then is the object written to the bucket (hash also stored as object metadata), and only after that the Document row and its audit entry, in one transaction. If that transaction fails the object is deleted; if storage is down the answer is 503 and no row exists.
The web client runs the cheap checks (extension, size, empty) first for feedback, but the API is the authority. A virus-scanning hook is still to come (§2 files/).

See §25.2 for why this replaces Cloudinary in the requested stack.

19. Webhooks
Outbound: subscribers register a URL, an event list and receive a signing secret. Deliveries are BullMQ jobs, signed X-Signature: sha256=HMAC(secret, timestamp + body) with a timestamp header to prevent replay. Retry 3× with exponential backoff, then dead-letter with an alert. Every attempt recorded in WebhookDelivery.

Implementation (Sprint 8):
- Subscriptions (SYSTEM_ADMIN): POST /admin/webhooks {url, events} → 201 with the signing secret (whsec_…, 256-bit) exactly once; it is stored AES-256-GCM encrypted (it must be recoverable to sign with) and never listed. Creating is CREATE_WEBHOOK (SYSTEM_ADMIN) — a subscription is a standing channel sending collection data out of the system. GET /admin/webhooks lists; POST /admin/webhooks/:id/disable {reason} is permanent (create a new one to resume, which also rotates the secret). Both writes are idempotent and audited in the same transaction; the audit row carries the URL without its query string.
- Events: CollectionPosted and CollectionCancelled only — the events actually dispatched. A subscriber that books postings must also hear about reversals. The cancellation's free-text reason is not sent.
- Envelope: {id, type, occurredAt, requestId, data}. id is derived from the aggregate (collection-posted-<collectionId>) and sent as X-Webhook-Id; delivery is at-least-once and subscribers dedupe on it. Headers: X-Timestamp (unix seconds), X-Signature: sha256=hex(HMAC-SHA256(secret, X-Timestamp ‖ body)) — literal concatenation, no separator — X-Webhook-Event, X-Request-Id. Receivers reject timestamps more than 300 s from their clock (verifyWebhookSignature in webhooks/signature.ts is the reference check).
- Queue `webhook`, two job names: dispatch (one per event, jobId whd-<eventId> so a replayed event is dispatched once) adds one deliver job per active subscription (jobId whs-<subscriptionId>-<eventId>), so a dead subscriber never delays or re-sends to a healthy one. deliver re-reads the subscription (a disabled one receives nothing more), signs at send time, POSTs, and appends one WebhookDelivery row per attempt: attempt, statusCode (null when no response — refused, timeout, blocked), error, deliveredAt (2xx only). Only 2xx is success; redirects are never followed.
- Retries (§12.2 webhook-retry): deliver jobs use 3 attempts with exponential backoff from 5 minutes — retried 5 and then 10 minutes later — as BullMQ delayed jobs (shared across workers, survive restarts). The third failure is dead-lettered and alerted like every other queue (jobs/failures.ts). There is deliberately no separate cron poller: two retry mechanisms for one delivery would double-send, and a dead-lettered delivery would not stay dead. Every failed attempt increments webhook_delivery_failures_total.
- SSRF: the URL is admin-supplied and fetched from inside the network. Production requires https, refuses IP-literal and internal-name targets (localhost, *.internal, *.local) at creation and before every attempt, and resolves the host inside the socket's own DNS lookup, refusing if any resolved address is private, loopback, link-local (cloud metadata), CGNAT, multicast or reserved (IPv4-mapped IPv6 judged as IPv4) — the checked address is the connected address, so DNS rebinding does not get through. WEBHOOK_ALLOW_LOCAL_TARGETS relaxes this for local receivers and tests only; the process refuses to start with it in production. Each attempt has a 10 s whole-exchange deadline (WEBHOOK_TIMEOUT_MS) and reads at most 1 KB of the response.

Inbound (Phase 2): bank/POS payment notifications. Every inbound webhook verifies the provider signature, is rate-limited, and is idempotent by provider transaction id — a duplicate notification must never create a second collection. Inbound payments land in a PENDING_MATCH state for accounting review rather than posting automatically; auto-posting money the system did not originate is how reconciliation nightmares start.

20. Observability
Logging — Pino. Structured JSON. Every log line carries requestId, userId, route, durationMs via AsyncLocalStorage in traceContext.ts, so no function needs to thread a logger through its signature.

export const als = new AsyncLocalStorage<TraceContext>();
export const logWithContext = (level: Level, msg: string, data?: object) =>
  logger[level]({ ...als.getStore(), ...data }, msg);
Redaction is configured at the logger, not at call sites: passwords, tokens, TCKN, passport numbers, authorization headers, and full request bodies on auth routes.

Metrics — prom-client. Default Node metrics plus domain counters: collections_posted_total{branch,method}, collection_amount_total, collections_cancelled_total, allocation_duration_seconds, reconciliation_mismatches_total (alert on any non-zero), job_failures_total{queue}, webhook_delivery_failures_total, auth_failures_total, overdue_files_gauge{bucket}.

Tracing. requestId.middleware.ts generates or accepts X-Request-Id, propagates it into logs, audit rows, domain event records and webhook payloads. One id traces a request from the browser through the API, into the audit log, out to a queued job and on to an outbound webhook.

Health. /health/live (process up), /health/ready (Postgres + Redis reachable), /metrics (bound to the internal network only).

21. Realtime
Socket.IO with the Redis adapter so events reach clients regardless of which API instance holds the socket. JWT-authenticated on connect; the same AuthContext and scope rules apply.

Rooms: user:{id}, branch:{id}, file:{id}, role:{role}.

Staff notifications (§39, the header bell; client 2026-10). In-app only, addressed to one user, never to a customer — distinct from §17's SMS/e-mail (notification.service.ts). Table StaffNotification (type, title, body, link, payload JSON, unique dedupeKey, readAt). First type DAILY_DUE_REMINDER: the sweep queue's daily-due-reminder job (08:30 Europe/Istanbul since 2026-11-02, was 10:00; a job scheduler like the nightly jobs) runs staffNotification.service runDailyDueReminder — open installments of ACTIVE files' plans in force whose effective due date (§8.1) is today, the same set as Banko Ekranı's "Bugün" list — and the pure domain buildDailyDueDigests decides recipients under §13.1: a COLLECTION_AGENT gets their own files in their own branch ("Bugün vadesi gelen 5 hastanız var. Toplam beklenen tahsilat: 45.000,00 ₺."), every BRANCH_MANAGER the branch total plus the patients no agent of the branch was told about; nobody with nothing due, no other role. Patients are distinct customers; amounts are what is still open, bigint, per currency. Bodies hold counts and totals only, no patient names. One row per (day, user) via dedupeKey and createMany skipDuplicates, so a retry never notifies twice; only newly inserted rows are pushed as notification:new to user:{id}. API: GET /notifications (own, newest first, unreadCount), POST /notifications/:id/read (own only; the first readAt is kept), POST /notifications/read-all — RBAC VIEW_OWN_NOTIFICATIONS (every role), writes idempotent. The bell (header) shows a red unread badge, lists the payloads, and a click marks read and opens /#banko (the dashboard's Banko Ekranı, Bugün tab by default).

Emitted: new notifications (§39), dashboard invalidation, collection posted on an open file, restructuring approval status, export ready. Nothing security-relevant is trusted from the client — sockets are output-only for business data; all mutations go through the HTTP API where validation, RBAC, idempotency and audit live.

22. Testing strategy
Proportional to financial risk.

Domain unit tests (highest coverage): allocate() in all three modes; partial, early, over payment; remainder dispositions; generateSchedule() for all plan types including month-end and leap-year fixed due days; rounding remainder placement; aging boundaries; computeRiskScore(); every state transition guard.
Property-based tests: generate random sequences of post / cancel / restructure / refund and assert every invariant in §4 still holds. This catches what example-based tests miss.
Integration tests: against real Postgres (Testcontainers). After every operation, assert ledger and allocations agree.
Concurrency test: N parallel postings against one file; assert no over-allocation and that allocations sum to collections.
Authorization tests: every cell of the §13.2 matrix, positive and negative, including scope leakage attempts.
Security tests: auth flows, refresh reuse detection, rate limits, idempotency replay, signed-URL expiry.
Job tests: each scheduled job run twice, asserting identical end state.
23. Delivery plan
Sprint	Content
0	Open questions answered, schema frozen, monorepo, CI, Docker, observability skeleton
1	Auth (Argon2, JWT rotation, sessions), RBAC, audit infrastructure, rate limiting
2	Customer card, encrypted fields + blind index, search, documents with signed URLs
3	Receivable file, plan generation, preview, activation gate, down payment
4	Allocation engine + collection posting — highest risk, do not compress
5	Cancellation, correction, refund, advance, ledger, statement
6	Domain events, BullMQ queues, aging, tasks, interactions, promises, notifications
7	Dashboard, reports, PDF/Excel/CSV export, Socket.IO
8	Reconciliation job, security audit screen, webhooks, hardening, UAT, go-live
Phase 2 (restructuring, legal module, WhatsApp automation, advanced risk, predicted collections, bank/POS) quoted and scheduled separately after Phase 1 is in production.

24. Open questions for the client
#	Question	Impact if answered late
Q1	One organisation or multiple companies on one deployment?	Retrofitting a tenant discriminator is a rewrite
Q2	Volume: customers, open files, collections/day, concurrent users?	Decides whether reports need a read replica
Q3	Can a collection be in a different currency than its file?	FX capture and revaluation are unspecified work
Q4	Existing debt data to migrate at go-live?	Historical partial payments are the hardest migration
Q5	KVKK: retention period, TCKN encryption obligation, DPO contact?	Affects storage design and cost
Q6	Who signs off the risk weights (§15)?	Blocks risk module acceptance
Q7	Is automated SMS to debtors a commercial message under İYS?	Blocks Phase 2 messaging; legal answer required
Q8	On-premise or cloud hosting, and who operates backups?	Affects deployment design and support contract
Q9	KVKK: may call notes / document contents be sent (redacted) to a third-party AI provider? DPA, processing inventory entry, explicit consent for special-category (health) data?	Blocks AI features (AI_ASSIST_ENABLED stays false); legal answer required
25. Deviations
25.1 From the client spec
Aging ranges differ between §20 and §30 (1–3/4–7/8–15/16–30/31–60/61–90/90+ vs 1–7/8–30/31–60/61–90/90+). Treated as two independent configurations. Confirm this is intentional.
  Implemented (2026-11-01): §20 gecikme sınıfları (Yeni Gecikme … Hukuki Takip Adayı) are stored in SystemSetting AGING_BUCKETS, editable by SYSTEM_ADMIN in Sistem Ayarları (only the day ranges; seven fixed codes; first starts at day 1, contiguous, last open-ended; "90+" read as 91+; each change audited as settings.update in the same transaction). They drive the §21 automatic tasks (priority by class; never a second OPEN/IN_PROGRESS automatic task for the same installment, so a range change cannot duplicate tasks), the Gecikmiş Alacaklar screen, Hukuki Takip Adayları (threshold = start of the last class), §4 Risk Altındaki Alacak (overdue from the Yüksek Risk class on) and the §39 "Hukuki takip eşiği aşıldı" notice. The §30 aging report keeps its own fixed rows (Vadesi Gelmemiş, 1–7, 8–30, 31–60, 61–90, 90+ Gün); its rows open the customer list (/customers?agingBucket=…).
§3 menu (2026-11-01): Yapılandırma itself is phase 2, so the "Yapılandırmalar" entry holds the change requests (vade / borç azaltma / borç silme) with a "Bekleyen" tab; /approvals redirects there. "Hukuki Takip" is the read-only Hukuki Takip Adayları list until the legal module (phase 2). Hukuki Takipteki Alacak (§4) = open balance of ACTIVE files with legalStatus TRANSFERRED / IN_PROCEEDINGS (0 until phase 2).
§39 notifications (2026-11-01; 08:30 since 2026-11-02): Vade geçti (installments that fell due yesterday, digest), Ödeme sözü bugün, Görev gecikti (digest) at 08:30 with the due-today digest; Ödeme sözü tutulmadı when evaluation judges a promise BROKEN; Hukuki takip eşiği aşıldı with the 00:15 task pass (once per file and plan version per recipient). Every row has a dedupe key; re-runs notify nobody twice. No patient names in notification text.
Unassigned files (§21 "Gecikme oluştuğunda sistem otomatik görev oluşturmalıdır", client 2026-11-02): an overdue file without a Sorumlu Personel is no longer skipped — its automatic task goes to the active branch manager of the file's branch (several → first by full name, then id; aging.service firstActiveBranchManager); with none the installment is skipped, counted (skippedUnassigned) and logged as a warning with the file id. "No new automatic task while the installment has an open one" is unchanged. The Bugün vadesi gelen / Vadesi geçti digests already include an unassigned file in every branch manager's single branch digest (no duplicates).
Muhasebe digests (§34 "Tahsilat kontrolü"; §39 names no recipient roles — client 2026-11-02): to every active user of DIGEST_RECIPIENT_ROLES (staffNotification.service; ACCOUNTING only — the GENERAL_MANAGER can be added by one line), each narrowed to their own §13.1 scope with fileScopeFilter: DUE_TODAY_SUMMARY "Bugün vadesi gelen" and OVERDUE_SUMMARY "Vadesi geçti" (yesterday's unpaid installments, the runOverdueDigest rule: effective due = COALESCE(carriedDueDate, dueDate), ACTIVE files and plans) at 08:30 — ONE each per user per day: installment count, file count, total per currency, per-branch breakdown (branch name, count, total), links /#banko (the dashboard's Banko Ekranı, all branches for Muhasebe) and /overdue; LEGAL_THRESHOLD_SUMMARY "Hukuki takip eşiği aşıldı" with the 00:15 pass — ONE per user per night listing the files that crossed (file no, branch, days late, open balance; 20 in the body, all in the payload; a plan version already reported to that user is never listed again), link /legal. Never one notification per file for Muhasebe. Dedupe key per (type, day, user), pushed live (emitToUser). Görev gecikti already reaches any task owner, Muhasebe included. Pure builders in domain staffNotification/accountingDigest.ts.
Fixed due-day month-end behaviour (§8) undefined. Design assumes anchor-based min(day, daysInMonth).
Equal-installment rounding remainder (§7.1) placement undefined. Design assumes first installment.
Risk weights (§28) proposed, not specified. Requires sign-off.
Multi-currency (§6, §11): spec allows currency per file and per collection but never addresses cross-currency payment. Phase 1 requires collection currency to equal file currency.
SYSTEM_ADMIN has no financial access, though §34 is silent. Separation of duties: whoever can grant a permission must not be able to use it.
Cancelled collections stay visible on the statement (§19). Hiding them breaks reconciliation against the audit log.
Inbound bank/POS webhooks do not auto-post (§40). They land in PENDING_MATCH for accounting review.
25.2 From the requested stack
Three substitutions, with reasons:

Cloudinary → S3-compatible private storage. Cloudinary is a media CDN optimised for public image and video delivery with transformation URLs. The documents here are identity cards, passports, contracts, promissory notes and bank receipts (§37) — the most sensitive personal data in the system, under KVKK, needing private access, per-download audit and controlled retention. Cloudinary's model is the opposite of that. Use MinIO on-premise or AWS S3 with a private bucket and signed URLs. If the client later wants patient photos or marketing assets, Cloudinary is fine for those specifically.

node-cron → BullMQ repeatable jobs. node-cron fires in whichever process holds the timer, with no distributed coordination. Two API instances means the nightly reconciliation runs twice, concurrently, on the same rows. BullMQ repeatable jobs dispatch once regardless of worker count. If node-cron is kept for readability, it must only enqueue a BullMQ job with a deterministic jobId, never perform work itself.

JavaScript → TypeScript, no exceptions. Listed as an option in the brief; it is not a real one for a system that moves money. strict: true throughout.

Two things in the requested stack that are right and worth stating: domain events as an in-process emitter with side effects on BullMQ is exactly correct here — it gives decoupling without the operational weight of a broker, and without the trap of event sourcing. And idempotency is not "if needed": every write endpoint gets it (INV-13), because a collection agent double-clicking on a bad connection is a routine event, and recording the payment twice is a real financial error.

25.3 From this document's own earlier decisions
Two amendments made after Sprint 0 infrastructure work:

Prisma 6 → Prisma 5.22.0. prisma and @prisma/client are pinned to exactly 5.22.0 (no caret) and must always be the same version. The CLI is only ever run through the workspace (pnpm exec / pnpm --filter @alacak-takip/api exec), never pnpm dlx or npx, which bypass the lockfile and pulled a newer CLI whose generated client didn't match the installed runtime. Moving to a newer major is a dedicated change of its own — both packages bumped together to one exact version, integration and concurrency suites as the gate — never bundled with feature work.

apps/web → packages/domain. §2 originally allowed apps/web to import packages/shared only. It now also imports packages/domain, for the reasons given in §2. packages/domain's purity rules are unchanged, and are what make this safe.
