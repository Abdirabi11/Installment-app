import type { Env } from '../config/env.js';
import { CircuitBreakingSender } from './circuitBreaker.js';
import { LogSender } from './logSender.js';
import { SmtpSender } from './smtpSender.js';
import type { Channel, MessageSender } from './types.js';
import { TwilioSmsSender } from './twilioSender.js';

// One sender per channel, each behind its own circuit breaker (§17 "circuit
// breaker per provider"). env validation (config/env.ts) has already
// guaranteed the live settings exist when COMMS_MODE=live.
export const createSenders = (env: Env): Record<Channel, MessageSender> => {
  if (env.COMMS_MODE === 'log') {
    return { EMAIL: new LogSender('EMAIL'), SMS: new LogSender('SMS') };
  }
  const email = SmtpSender.fromOptions({
    host: env.SMTP_HOST as string,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    ...(env.SMTP_USER ? { user: env.SMTP_USER } : {}),
    ...(env.SMTP_PASS ? { pass: env.SMTP_PASS } : {}),
    from: env.SMTP_FROM as string,
  });
  const sms = new TwilioSmsSender({
    accountSid: env.TWILIO_ACCOUNT_SID as string,
    authToken: env.TWILIO_AUTH_TOKEN as string,
    from: env.TWILIO_FROM as string,
    apiBase: env.TWILIO_API_BASE,
  });
  const breaker = { failureThreshold: 5, openMs: 60_000 };
  return { EMAIL: new CircuitBreakingSender(email, breaker), SMS: new CircuitBreakingSender(sms, breaker) };
};
