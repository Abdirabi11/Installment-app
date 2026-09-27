import nodemailer from 'nodemailer';

import type { MessageSender, OutboundMessage, SendResult } from './types.js';

// Only the long-stable core of Nodemailer is relied on — createTransport and
// sendMail resolving to { messageId } — behind this narrow type, rather than
// the full community typings (which trail the library by a major version).
type Transport = { sendMail(mail: { from: string; to: string; subject: string; text: string }): Promise<{ messageId?: string }> };

export type SmtpOptions = { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string };

export class SmtpSender implements MessageSender {
  readonly channel = 'EMAIL' as const;
  readonly provider = 'smtp';

  // `transport` is injectable so tests can hand in Nodemailer's own
  // jsonTransport (no network) and still run the real sendMail path.
  constructor(
    private readonly from: string,
    private readonly transport: Transport,
  ) {}

  static fromOptions(options: SmtpOptions): SmtpSender {
    const transport = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.secure,
      ...(options.user ? { auth: { user: options.user, pass: options.pass ?? '' } } : {}),
      // Bounded, so a hung SMTP server fails the job instead of holding it.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    }) as unknown as Transport;
    return new SmtpSender(options.from, transport);
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const info = await this.transport.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject ?? '',
      text: message.text,
    });
    if (!info.messageId) {
      throw new Error('SMTP server accepted the message but returned no message id');
    }
    return { provider: this.provider, providerMessageId: info.messageId };
  }
}
