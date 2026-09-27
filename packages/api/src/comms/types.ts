// §17 — every outbound channel sits behind this one interface, so the
// notification worker never knows (or cares) which provider is behind it.
export type Channel = 'EMAIL' | 'SMS';

export type OutboundMessage = {
  channel: Channel;
  to: string; // e-mail address or E.164 phone number
  subject?: string; // e-mail only
  text: string;
};

export type SendResult = {
  provider: string;
  providerMessageId: string;
};

export interface MessageSender {
  readonly channel: Channel;
  readonly provider: string;
  send(message: OutboundMessage): Promise<SendResult>;
}
