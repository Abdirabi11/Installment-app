import { randomUUID } from 'node:crypto';

import { logWithContext } from '../observability/logger.js';
import { maskRecipient } from './mask.js';
import type { Channel, MessageSender, OutboundMessage, SendResult } from './types.js';

// COMMS_MODE=log — the default. Renders and records like the real thing,
// but only writes a (masked) log line: a dev machine or CI run can never
// text or e-mail a real debtor.
export class LogSender implements MessageSender {
  readonly provider = 'log';
  constructor(readonly channel: Channel) {}

  async send(message: OutboundMessage): Promise<SendResult> {
    logWithContext('info', 'COMMS_MODE=log — message not sent', {
      channel: message.channel,
      to: maskRecipient(message.channel, message.to),
      subject: message.subject,
      length: message.text.length,
    });
    return { provider: this.provider, providerMessageId: `log-${randomUUID()}` };
  }
}
