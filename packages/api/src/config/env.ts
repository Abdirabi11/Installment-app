import { z } from 'zod';

// "true" / "false" only. z.coerce.boolean() is NOT used for flags: it is
// JavaScript truthiness, so the string "false" would become true — a legal
// gate that could not be switched off by writing false.
const booleanFlag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((v) => v === 'true');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    // Worker's internal Prometheus endpoint (§20) — never published outside the container network.
    METRICS_PORT: z.coerce.number().int().positive().default(9464),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    JWT_ACCESS_PRIVATE_KEY: z.string().min(1, 'JWT_ACCESS_PRIVATE_KEY is required'),
    JWT_ACCESS_PUBLIC_KEY: z.string().min(1, 'JWT_ACCESS_PUBLIC_KEY is required'),
    ENCRYPTION_KEY: z.string().min(1, 'ENCRYPTION_KEY is required'),
    BLIND_INDEX_KEY: z.string().min(1, 'BLIND_INDEX_KEY is required'),
    CORS_ORIGIN: z.string().min(1, 'CORS_ORIGIN is required'),
    // Reverse proxies in front of the API whose X-Forwarded-For Express may
    // trust (§6.4). 0 = none (the API faces clients directly — local dev).
    // docker-compose sets 1: Caddy, which overwrites any client-supplied
    // X-Forwarded-For, so req.ip is the real client and a spoofed header
    // cannot dodge the IP rate limits. Never set it higher than the actual
    // number of proxies: each extra hop trusts a header a client controls.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    // Collection posting controls (collection/controls.ts in the domain).
    // Whole lira. A collection dated more than BACKDATE_WINDOW_DAYS ago needs
    // a supervisor and a reason; no collection above COLLECTION_MAX_TRY; a
    // collection agent may bank at most STAFF_OVERPAYMENT_LIMIT_TRY of
    // overpayment and may never flag one for refund.
    BACKDATE_WINDOW_DAYS: z.coerce.number().int().min(0).max(31).default(3),
    COLLECTION_MAX_TRY: z.coerce.number().int().positive().max(1_000_000_000).default(1_000_000),
    STAFF_OVERPAYMENT_LIMIT_TRY: z.coerce.number().int().min(0).max(1_000_000_000).default(10_000),
    COOKIE_DOMAIN: z.string().optional(),
    S3_ENDPOINT: z.string().min(1, 'S3_ENDPOINT is required'),
    S3_REGION: z.string().min(1, 'S3_REGION is required'),
    S3_BUCKET: z.string().min(1, 'S3_BUCKET is required'),
    S3_ACCESS_KEY: z.string().min(1, 'S3_ACCESS_KEY is required'),
    S3_SECRET_KEY: z.string().min(1, 'S3_SECRET_KEY is required'),
    S3_FORCE_PATH_STYLE: booleanFlag(true),

    // ── Communications — §17 ──────────────────────────────────────────────
    // log  → messages are rendered and logged (masked), never sent. Default,
    //        so a dev machine or CI can never text a real debtor.
    // live → Nodemailer SMTP + Twilio SMS; their settings become required.
    COMMS_MODE: z.enum(['log', 'live']).default('log'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanFlag(false), // true = implicit TLS (465); false = STARTTLS
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().optional(),
    TWILIO_ACCOUNT_SID: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    TWILIO_FROM: z.string().optional(),
    TWILIO_API_BASE: z.string().url().default('https://api.twilio.com'),
    // §17 / open question Q7: whether automated SMS to debtors is a
    // commercial message under İYS/ETK is a legal question. Off until the
    // client has a written answer. Transactional receipts are not affected.
    AUTOMATED_DEBTOR_SMS_ENABLED: booleanFlag(false),

    // ── Password confirmation for high-risk actions (client, 2026-10) ─────
    // 2FA was removed (2026-10-29). In its place the signed-in user re-types
    // their own current password to confirm cancelling or correcting a
    // collection, refunds, applying an advance, cancelling / closing a file,
    // due-date change, debt reduction and write-off, and the administrator's
    // permission, role/branch, password-reset and deactivation actions
    // (middlewares/confirmPassword.middleware.ts). true by default; false
    // turns the check off everywhere (the field is then accepted and ignored).
    CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS: booleanFlag(true),

    // ── Outbound webhooks — §19 ───────────────────────────────────────────
    // The subscriber URL is typed in by an administrator and fetched by the
    // worker, from inside the network: without a guard it is a way to make
    // the server call its own database, Redis or the cloud metadata service.
    // Default (false): https only, and every resolved address must be public.
    // true: also plain http and private/loopback targets — for a developer's
    // local receiver and the test suite only; refused in production.
    WEBHOOK_ALLOW_LOCAL_TARGETS: booleanFlag(false),
    WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(10_000),

    // ── Görüşme Asistanı (AI-assisted interaction drafts) ─────────────────
    // Off by default: the agent's call note leaves our infrastructure for a
    // third-party model provider, which is personal-data processing under
    // KVKK (open question Q9 — DPA with the provider, entry in the client's
    // processing inventory). Switch on only with that answer in writing.
    // Identifiers in the note are redacted before egress either way.
    AI_ASSIST_ENABLED: booleanFlag(false),
    ANTHROPIC_API_KEY: z.string().optional(),
    AI_ASSIST_MODEL: z.string().min(1).default('claude-opus-5-5'),
    AI_ASSIST_TIMEOUT_MS: z.coerce.number().int().positive().max(60_000).default(20_000),
    // A promise further out than this is dropped from a draft (the agent can
    // still record one by hand).
    AI_PROMISE_MAX_DAYS: z.coerce.number().int().min(1).max(365).default(90),

    // ── Adli Muhasebe (forensic follow-up of reconciliation findings) — §12.4
    // The deterministic rules always run. The AI narrative sends allowlisted
    // ledger data (ids, amounts, dates; never names or free text) to the
    // model provider — still processing under KVKK (Q9), so it has its own
    // flag, off by default, independent of the Görüşme Asistanı's.
    AI_FORENSICS_ENABLED: booleanFlag(false),
    AI_FORENSICS_MODEL: z.string().min(1).default('claude-opus-5-5'),
    AI_FORENSICS_TIMEOUT_MS: z.coerce.number().int().positive().max(600_000).default(120_000),
    // Per finding: model calls, and input + output tokens across them.
    AI_FORENSICS_MAX_STEPS: z.coerce.number().int().min(1).max(50).default(12),
    AI_FORENSICS_MAX_TOKENS: z.coerce.number().int().min(10_000).max(2_000_000).default(250_000),
    // CANCEL_REPOST_SAME_USER: a re-post this close to a cancellation, by
    // the same user, outside the correction flow.
    FORENSIC_REPOST_WINDOW_MINUTES: z.coerce.number().int().min(0).max(24 * 60).default(30),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV === 'production' && v.WEBHOOK_ALLOW_LOCAL_TARGETS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['WEBHOOK_ALLOW_LOCAL_TARGETS'], message: 'must be false in production' });
    }
    if (v.AI_ASSIST_ENABLED && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ANTHROPIC_API_KEY'], message: 'ANTHROPIC_API_KEY is required when AI_ASSIST_ENABLED=true' });
    }
    if (v.AI_FORENSICS_ENABLED && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ANTHROPIC_API_KEY'], message: 'ANTHROPIC_API_KEY is required when AI_FORENSICS_ENABLED=true' });
    }
    if (v.COMMS_MODE !== 'live') return;
    for (const key of ['SMTP_HOST', 'SMTP_FROM', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'] as const) {
      if (!v[key]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required when COMMS_MODE=live` });
      }
    }
  });

// The process refuses to start with a missing or malformed secret rather than
// failing at 3am — see ARCHITECTURE.md §6.2.
export const env = envSchema.parse(process.env);

export type Env = z.infer<typeof envSchema>;
