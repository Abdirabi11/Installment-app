import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
















const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], 
  ['10.0.0.0', 8], 
  ['100.64.0.0', 10], 
  ['127.0.0.0', 8], 
  ['169.254.0.0', 16], 
  ['172.16.0.0', 12], 
  ['192.0.0.0', 24], 
  ['192.0.2.0', 24], 
  ['192.168.0.0', 16], 
  ['198.18.0.0', 15], 
  ['198.51.100.0', 24], 
  ['203.0.113.0', 24], 
  ['224.0.0.0', 4], 
  ['240.0.0.0', 4], 
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 96], 
  ['64:ff9b::', 96], 
  ['100::', 64], 
  ['2001:db8::', 32], 
  ['fc00::', 7], 
  ['fe80::', 10], 
  ['ff00::', 8], 
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}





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
  if (family === 0) return true; 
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
      agent: false, 
      timeout: opts.timeoutMs,
    });

    
    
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
        if (size >= MAX_RESPONSE_BYTES) done(); 
      });
      res.on('end', done);
      res.on('error', done);
    });
    req.end(body);
  });
