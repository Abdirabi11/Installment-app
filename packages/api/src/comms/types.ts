

export type Channel = 'EMAIL' | 'SMS';

export type OutboundMessage = {
  channel: Channel;
  to: string; 
  subject?: string; 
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
