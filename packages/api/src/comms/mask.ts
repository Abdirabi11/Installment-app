import type { Channel } from './types.js';

// Recipients are logged and stored masked only: enough to recognise which
// number/address it was, not enough to be a copy of the customer's data.
//   +905551234567 → +90*******67      ayse.yilmaz@example.com → a***@example.com
export const maskRecipient = (channel: Channel, to: string): string => {
  if (channel === 'EMAIL') {
    const at = to.lastIndexOf('@');
    return at > 0 ? `${to[0]}***${to.slice(at)}` : '***';
  }
  const digits = to.replace(/[^\d+]/g, '');
  return digits.length > 5 ? `${digits.slice(0, 3)}${'*'.repeat(digits.length - 5)}${digits.slice(-2)}` : '***';
};
