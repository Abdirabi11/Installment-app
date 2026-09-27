import './setup-env.js';

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SmtpSender } from '../src/comms/smtpSender.js';
import { TwilioSmsSender } from '../src/comms/twilioSender.js';

// The real adapters against mock transports: a local HTTP server standing in
// for Twilio's Messages API, and Nodemailer's own jsonTransport (the real
// library, no network) for SMTP.

type Captured = { url: string; auth: string; contentType: string; form: URLSearchParams };
let server: Server;
let base: string;
const captured: Captured[] = [];
let nextStatus = 201;

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => resolve(body));
  });

beforeAll(async () => {
  server = createServer((req, res) => {
    void readBody(req).then((body) => {
      captured.push({ url: req.url ?? '', auth: req.headers.authorization ?? '', contentType: req.headers['content-type'] ?? '', form: new URLSearchParams(body) });
      res.writeHead(nextStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(nextStatus < 300 ? { sid: 'SM0123456789abcdef', status: 'queued' } : { code: 20003, message: 'Authenticate' }));
    });
  });
  server.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Twilio adapter', () => {
  const sender = () => new TwilioSmsSender({ accountSid: 'AC123', authToken: 'secret', from: '+15550001111', apiBase: base });

  it('posts a form-encoded message with Basic auth and returns the message SID', async () => {
    nextStatus = 201;
    const result = await sender().send({ channel: 'SMS', to: '+905551112233', text: 'Merhaba' });
    expect(result).toEqual({ provider: 'twilio', providerMessageId: 'SM0123456789abcdef' });
    const req = captured.at(-1);
    expect(req?.url).toBe('/2010-04-01/Accounts/AC123/Messages.json');
    expect(req?.auth).toBe(`Basic ${Buffer.from('AC123:secret').toString('base64')}`);
    expect(req?.contentType).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(req?.form ?? [])).toEqual({ To: '+905551112233', From: '+15550001111', Body: 'Merhaba' });
  });

  it('a provider error is thrown (so the job fails and retries), with Twilio’s reason', async () => {
    nextStatus = 401;
    await expect(sender().send({ channel: 'SMS', to: '+905551112233', text: 'x' })).rejects.toThrow('Twilio 401: Authenticate');
  });

  it('an unreachable provider fails within the timeout rather than hanging', async () => {
    const dead = new TwilioSmsSender({ accountSid: 'AC1', authToken: 't', from: '+1', apiBase: 'http://127.0.0.1:9', timeoutMs: 2_000 });
    await expect(dead.send({ channel: 'SMS', to: '+90555', text: 'x' })).rejects.toThrow();
  });
});

describe('SMTP adapter (Nodemailer)', () => {
  it('sends through the real Nodemailer pipeline and returns its message id', async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const sender = new SmtpSender('Alacak Takip <noreply@example.com>', transport as never);
    const result = await sender.send({ channel: 'EMAIL', to: 'ayse@example.com', subject: 'Ödemeniz alındı', text: 'Teşekkürler' });
    expect(result.provider).toBe('smtp');
    expect(result.providerMessageId).toMatch(/^<.+@.+>$/);
  });
});
