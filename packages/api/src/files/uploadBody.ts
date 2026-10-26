import { createHash } from 'node:crypto';

import type { Request } from 'express';

import { PayloadTooLargeError } from '../security/errors.js';

export type ReceivedBody = { buffer: Buffer; sha256: string; sizeBytes: number };

// Reads a raw request body, hashing it as it arrives, and never holding more
// than maxBytes: a declared Content-Length over the cap is refused before a
// byte is read, and a body that turns out larger (chunked, or a lying
// header) is cut off the moment it crosses the cap. The error middleware
// answers 413 with Connection: close, so the rest is never received.
//
// Buffering (bounded by maxBytes) rather than piping straight to storage is
// deliberate: nothing reaches the bucket until the whole file has passed the
// size, type and hash checks, so a rejected upload leaves nothing behind.
export const readBoundedBody = (req: Request, maxBytes: number): Promise<ReceivedBody> => {
  const declared = req.header('content-length');
  if (declared !== undefined && Number(declared) > maxBytes) {
    return Promise.reject(new PayloadTooLargeError(maxBytes));
  }

  return new Promise<ReceivedBody>((resolve, reject) => {
    const hash = createHash('sha256');
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      req.pause();
      reject(err);
    };
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > maxBytes) {
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      hash.update(chunk);
      chunks.push(chunk);
    };

    req.on('data', onData);
    req.once('end', () => {
      if (settled) return;
      settled = true;
      resolve({ buffer: Buffer.concat(chunks, size), sha256: hash.digest('hex'), sizeBytes: size });
    });
    req.once('error', fail);
    req.once('close', () => {
      if (!req.complete) fail(new Error('Upload aborted by client'));
    });
  });
};
