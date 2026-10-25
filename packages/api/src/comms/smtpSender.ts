import nodemailer from 'nodemailer';

import type { MessageSender, OutboundMessage, SendResult } from './types.js';




type Transport = { sendMail(mail: { from: string; to: string; subject: string; text: string }): Promise<{ messageId?: string }> };

export type SmtpOptions = { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string };

export class SmtpSender implements MessageSender {
  readonly channel = 'EMAIL' as const;
  readonly provider = 'smtp';

  
  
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
