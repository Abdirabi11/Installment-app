// One key per form/dialog instance, generated once and reused across
// retries of the *same* user-intended action (including a step-up retry —
// see step-up.ts) — INV-13: every write endpoint is idempotent under retry,
// keyed by this exact header (idempotencyKeyHeaderSchema, packages/shared).
export const newIdempotencyKey = (): string => crypto.randomUUID();
