import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// ══════════ SSRF guard for outbound webhooks — §19, §6 ══════════
// The URL is supplied by an administrator and fetched by the worker from
// inside the private network. Unguarded, a subscription pointing at
// http://169.254.169.254/ (cloud credentials), http://redis:6379/ or
// http://localhost:5432/ turns the webhook system into a proxy into our own
// infrastructure. So:
//   • https only (unless allowLocalTargets — dev/test only, refused in production);
//   • every address the host resolves to must be public, checked in the
//     socket's own DNS lookup — the address that is checked is the address
//     that is connected to, so DNS rebinding between "check" and "connect"
//     does not get through;
//   • IP-literal hosts (which skip DNS) are checked directly;
//   • redirects are never followed (a 3xx is just a failed delivery) — a
//     public URL must not be able to bounce the request to a private one.

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local — cloud metadata lives here
  ['172.16.0.0', 12], // private (Docker's default bridge)
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, incl. broadcast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 96], // unspecified, loopback, IPv4-compatible
  ['64:ff9b::', 96], // NAT64 — can map to any IPv4, including private ones
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

// ::ffff:a.b.c.d and ::ffff:XXXX:XXXX both reach an IPv4 host; judge them by
// that IPv4 address. (Current Node BlockList already matches mapped
// addresses against IPv4 rules; decoding explicitly keeps the guard from
// depending on that runtime detail.)
const mappedIpv4 = (address: string): string | null => {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (dotted?.[1]) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return null;
};

export const isBlockedAddress = (address: string): boolean => {
  const bare = address.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family === 0) return true; // not an address at all — refuse rather than guess
  if (family === 6) {
    const v4 = mappedIpv4(bare);
    return v4 !== null ? blocked.check(v4, 'ipv4') : blocked.check(bare, 'ipv6');
  }
  return blocked.check(bare, 'ipv4');
};

export class BlockedTargetError extends Error {
  readonly code = 'WEBHOOK_TARGET_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'BlockedTargetError';
  }
}

export type TargetPolicy = { allowLocalTargets: boolean };

// Static checks on the URL itself — at subscription time and again before
// every delivery (configuration can change between the two).
export const assertTargetAllowed = (rawUrl: string, policy: TargetPolicy): URL => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedTargetError('Webhook URL is not a valid URL');
  }
  if (url.username !== '' || url.password !== '') {
    throw new BlockedTargetError('Webhook URL must not contain credentials');
  }
  if (policy.allowLocalTargets) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BlockedTargetError('Webhook URL must use http(s)');
    return url;
  }
  if (url.protocol !== 'https:') {
    throw new BlockedTargetError('Webhook URL must use https');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0 && isBlockedAddress(host)) {
    throw new BlockedTargetError(`Webhook URL points at a private or reserved address (${host})`);
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new BlockedTargetError(`Webhook URL points at an internal host name (${host})`);
  }
  return url;
};

// The socket's DNS lookup: resolve every address, refuse if ANY is private
// (a host that resolves to both a public and a private address is not
// trusted), then hand the checked addresses to the socket.
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  const allOptions: LookupAllOptions = { ...options, all: true };
  dnsLookup(hostname, allOptions, (err, addresses: LookupAddress[]) => {
    if (err) {
      callback(err, '', 0);
      return;
    }
    const bad = addresses.find((a) => isBlockedAddress(a.address));
    if (bad || addresses.length === 0) {
      callback(new BlockedTargetError(`${hostname} resolves to a private or reserved address (${bad?.address ?? 'none'})`), '', 0);
      return;
    }
    if (options.all) {
      (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
      return;
    }
    const first = addresses[0] as LookupAddress;
    callback(null, first.address, first.family);
  });
};

export type PostResult =
  | { ok: true; statusCode: number }
  | { ok: false; statusCode: number | null; error: string };

const MAX_ERROR_LENGTH = 500;
const MAX_RESPONSE_BYTES = 1024;

const truncate = (text: string): string => (text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text);

const describeError = (err: unknown): string => {
  if (err instanceof BlockedTargetError) return `${err.code}: ${err.message}`;
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code ? `${code}: ${err.message}` : err.message;
  }
  return String(err);
};

// One POST. Never throws: every outcome is a PostResult, so the caller can
// record it. Only a 2xx is success; 3xx is not followed.
export const postWebhook = (
  rawUrl: string,
  headers: Record<string, string>,
  body: string,
  opts: TargetPolicy & { timeoutMs: number },
): Promise<PostResult> =>
  new Promise((resolve) => {
    let url: URL;
    try {
      url = assertTargetAllowed(rawUrl, opts);
    } catch (err) {
      resolve({ ok: false, statusCode: null, error: truncate(describeError(err)) });
      return;
    }

    let settled = false;
    const finish = (result: PostResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, {
      method: 'POST',
      headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      ...(opts.allowLocalTargets ? {} : { lookup: guardedLookup }),
      agent: false, // no pooled socket from an earlier, differently-resolved request
      timeout: opts.timeoutMs,
    });

    // Whole-exchange deadline, not just socket idle: a receiver that drips
    // one byte a second must not hold a worker slot indefinitely.
    const deadline = setTimeout(() => req.destroy(new Error(`timed out after ${opts.timeoutMs} ms`)), opts.timeoutMs);
    req.on('timeout', () => req.destroy(new Error(`timed out after ${opts.timeoutMs} ms`)));
    req.on('error', (err) => {
      clearTimeout(deadline);
      finish({ ok: false, statusCode: null, error: truncate(describeError(err)) });
    });
    req.on('response', (res: IncomingMessage) => {
      const statusCode = res.statusCode ?? 0;
      const chunks: Buffer[] = [];
      let size = 0;
      const done = (): void => {
        clearTimeout(deadline);
        if (statusCode >= 200 && statusCode < 300) {
          finish({ ok: true, statusCode });
        } else {
          const snippet = Buffer.concat(chunks).toString('utf8').replace(/\s+/g, ' ').trim();
          finish({ ok: false, statusCode, error: truncate(`HTTP ${statusCode}${snippet ? `: ${snippet}` : ''}`) });
        }
        res.destroy();
      };
      res.on('data', (chunk: Buffer) => {
        if (size < MAX_RESPONSE_BYTES) {
          chunks.push(chunk.subarray(0, MAX_RESPONSE_BYTES - size));
          size += chunk.length;
        }
        if (size >= MAX_RESPONSE_BYTES) done(); // enough to explain a failure; stop reading
      });
      res.on('end', done);
      res.on('error', done);
    });
    req.end(body);
  });
