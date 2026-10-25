import type { MessageSender, OutboundMessage, SendResult } from './types.js';





export type TwilioOptions = { accountSid: string; authToken: string; from: string; apiBase: string; timeoutMs?: number };

export class TwilioSmsSender implements MessageSender {
  readonly channel = 'SMS' as const;
  readonly provider = 'twilio';

  constructor(private readonly options: TwilioOptions) {}

  async send(message: OutboundMessage): Promise<SendResult> {
    const url = `${this.options.apiBase.replace(/\/$/, '')}/2010-04-01/Accounts/${encodeURIComponent(this.options.accountSid)}/Messages.json`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.options.accountSid}:${this.options.authToken}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: message.to, From: this.options.from, Body: message.text }).toString(),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { sid?: unknown; message?: unknown; code?: unknown };
    if (!res.ok || typeof body.sid !== 'string') {
      throw new Error(`Twilio ${res.status}: ${typeof body.message === 'string' ? body.message : 'no message id returned'}`);
    }
    return { provider: this.provider, providerMessageId: body.sid };
  }
}
