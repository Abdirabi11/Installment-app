import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// §19: X-Signature: sha256=HMAC(secret, timestamp + body), with the timestamp
// in its own header. The timestamp is inside the signed bytes, so a captured
// request cannot be replayed later with a fresh timestamp; the receiver
// rejects anything outside its tolerance window.
//
// "timestamp + body" is literal concatenation: unix seconds (digits only)
// followed by the JSON body (which always starts with "{"), so the boundary
// is unambiguous without a separator.
export const SIGNATURE_HEADER = 'X-Signature';
export const TIMESTAMP_HEADER = 'X-Timestamp';
export const WEBHOOK_ID_HEADER = 'X-Webhook-Id';
export const WEBHOOK_EVENT_HEADER = 'X-Webhook-Event';

// What we recommend to subscribers, and what verifyWebhookSignature defaults to.
export const DEFAULT_TOLERANCE_SECONDS = 300;

// 256-bit random secret, shown to the administrator once at creation and
// stored only encrypted (AES-256-GCM) — it has to be recoverable to sign
// with, so it cannot be hashed like a password.
export const generateWebhookSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

export const computeSignature = (secret: string, timestamp: number, body: string): string =>
  `sha256=${createHmac('sha256', secret).update(`${timestamp}${body}`).digest('hex')}`;

export type SignatureCheck =
  | { valid: true }
  | { valid: false; reason: 'MALFORMED' | 'TIMESTAMP_OUT_OF_TOLERANCE' | 'SIGNATURE_MISMATCH' };

// The receiver's side, exactly as we document it for subscribers — also what
// the test suite verifies deliveries with. `now` is injected (no Date.now()).
export const verifyWebhookSignature = (input: {
  secret: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  body: string;
  now: Date;
  toleranceSeconds?: number;
}): SignatureCheck => {
  const { timestampHeader, signatureHeader } = input;
  if (!timestampHeader || !/^\d{1,12}$/.test(timestampHeader) || !signatureHeader || !/^sha256=[0-9a-f]{64}$/.test(signatureHeader)) {
    return { valid: false, reason: 'MALFORMED' };
  }
  const timestamp = Number(timestampHeader);
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(Math.floor(input.now.getTime() / 1000) - timestamp) > tolerance) {
    return { valid: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE' };
  }
  const expected = Buffer.from(computeSignature(input.secret, timestamp, input.body));
  const received = Buffer.from(signatureHeader);
  // Both are "sha256=" + 64 hex chars here, so the lengths match.
  if (!timingSafeEqual(expected, received)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { valid: true };
};
