import { randomUUID } from 'node:crypto';

import { logWithContext } from '../observability/logger.js';
import { maskRecipient } from './mask.js';
import type { Channel, MessageSender, OutboundMessage, SendResult } from './types.js';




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
