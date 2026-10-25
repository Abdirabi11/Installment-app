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



export const buildStorageKey = (customerId: string, documentId: string, ext: string): string => {
  const cleanExt = ext.replace(/^\./, '').toLowerCase();
  return `${customerId}/${documentId}${cleanExt ? `.${cleanExt}` : ''}`;
};




export const uploadBuffer = async (storageKey: string, body: Buffer, contentType: string): Promise<void> => {
  await s3.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey, Body: body, ContentType: contentType }));
};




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





export const objectStorage = {
  put: async (storageKey: string, body: Buffer, contentType: string, sha256Hex: string): Promise<void> => {
    await s3.send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: storageKey,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
        
        
        
        Metadata: { sha256: sha256Hex },
      }),
    );
  },
  remove: async (storageKey: string): Promise<void> => {
    await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: storageKey }));
  },
};
