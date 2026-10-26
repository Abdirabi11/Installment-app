import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { env } from '../config/env.js';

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

// fileName, when given, becomes the Content-Disposition the browser saves
// the file under (RFC 6266: an ASCII fallback plus the UTF-8 original, so
// "Yaşlandırma Raporu.pdf" keeps its Turkish letters).
const asciiFallback = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/["\\]/g, '');

export const getDownloadUrl = async (storageKey: string, fileName?: string): Promise<string> => {
  const command = new GetObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: storageKey,
    ...(fileName
      ? { ResponseContentDisposition: `attachment; filename="${asciiFallback(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}` }
      : {}),
  });
  return getSignedUrl(s3, command, { expiresIn: DOWNLOAD_URL_TTL_SECONDS });
};

// ══════════ Document objects — §18 ══════════
// The one place the document pipeline touches the bucket. An object rather
// than loose functions so a test can stand in for a storage outage
// (vi.spyOn(objectStorage, 'put')) and prove no Document row is written.
export const objectStorage = {
  put: async (storageKey: string, body: Buffer, contentType: string, sha256Hex: string): Promise<void> => {
    await s3.send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: storageKey,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
        // Stored as object metadata so the bucket itself records what the
        // bytes hashed to at upload time (§18 tamper evidence), alongside the
        // Document row.
        Metadata: { sha256: sha256Hex },
      }),
    );
  },
  remove: async (storageKey: string): Promise<void> => {
    await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey }));
  },
};
