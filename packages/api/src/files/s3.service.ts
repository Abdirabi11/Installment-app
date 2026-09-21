import { createHash } from 'node:crypto';

import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { env } from '../config/env.js';

const UPLOAD_URL_TTL_SECONDS = 5 * 60;
const DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  forcePathStyle: env.S3_FORCE_PATH_STYLE,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  },
});

// Storage key format: {customerId}/{documentId}.{ext} — never the
// user-supplied filename. Original name is kept as metadata only — §18.
export const buildStorageKey = (customerId: string, documentId: string, ext: string): string => {
  const cleanExt = ext.replace(/^\./, '').toLowerCase();
  return `${customerId}/${documentId}${cleanExt ? `.${cleanExt}` : ''}`;
};

// §16's export worker generates the file server-side (no client involved),
// so unlike documents there's nothing to presign — the worker just puts the
// bytes it already built directly.
export const uploadBuffer = async (storageKey: string, body: Buffer, contentType: string): Promise<void> => {
  await s3.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: body, ContentType: contentType }));
};

export const getUploadUrl = async (storageKey: string, contentType: string): Promise<string> => {
  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: storageKey,
    ContentType: contentType,
  });
  return getSignedUrl(s3, command, { expiresIn: UPLOAD_URL_TTL_SECONDS });
};

export const getDownloadUrl = async (storageKey: string): Promise<string> => {
  const command = new GetObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: storageKey,
  });
  return getSignedUrl(s3, command, { expiresIn: DOWNLOAD_URL_TTL_SECONDS });
};

export class StoredObjectNotFoundError extends Error {
  constructor(storageKey: string) {
    super(`Object not found in storage: ${storageKey}`);
    this.name = 'StoredObjectNotFoundError';
  }
}

// The client uploads directly to S3 via a presigned PUT, so the API never
// sees the bytes at upload time. To still satisfy §18 ("SHA-256 of every
// uploaded file stored, so tampering is detectable") and §37's trust
// boundary, the register step fetches the object back and recomputes the
// hash server-side rather than trusting the client's reported value.
export const verifyStoredObject = async (storageKey: string): Promise<{ sha256: string; sizeBytes: number }> => {
  let body: AsyncIterable<Uint8Array>;
  try {
    const result = await s3.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey }));
    if (!result.Body) {
      throw new StoredObjectNotFoundError(storageKey);
    }
    body = result.Body as AsyncIterable<Uint8Array>;
  } catch (err) {
    if (err instanceof StoredObjectNotFoundError) {
      throw err;
    }
    throw new StoredObjectNotFoundError(storageKey);
  }

  const hash = createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of body) {
    hash.update(chunk);
    sizeBytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), sizeBytes };
};
