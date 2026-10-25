import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';









export const SIGNATURE_HEADER = 'X-Signature';
export const TIMESTAMP_HEADER = 'X-Timestamp';
export const WEBHOOK_ID_HEADER = 'X-Webhook-Id';
export const WEBHOOK_EVENT_HEADER = 'X-Webhook-Event';


export const DEFAULT_TOLERANCE_SECONDS = 300;




export const generateWebhookSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

export const computeSignature = (secret: string, timestamp: number, body: string): string =>
  `sha256=${createHmac('sha256', secret).update(`${timestamp}${body}`).digest('hex')}`;

export type SignatureCheck =
  | { valid: true }
  | { valid: false; reason: 'MALFORMED' | 'TIMESTAMP_OUT_OF_TOLERANCE' | 'SIGNATURE_MISMATCH' };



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
  
  if (!timingSafeEqual(expected, received)) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { valid: true };
};
