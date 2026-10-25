import type { Channel } from './types.js';




export const maskRecipient = (channel: Channel, to: string): string => {
  if (channel === 'EMAIL') {
    const at = to.lastIndexOf('@');
    return at > 0 ? `${to[0]}***${to.slice(at)}` : '***';
  }
  const digits = to.replace(/[^\d+]/g, '');
  return digits.length > 5 ? `${digits.slice(0, 3)}${'*'.repeat(digits.length - 5)}${digits.slice(-2)}` : '***';
};
