import { randomUUID } from 'node:crypto';

import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPES_BY_EXTENSION,
  documentExtensionOf,
  type DocumentExtension,
  type SearchDocumentInput,
  type UploadDocumentQueryInput,
} from '@alacak-takip/shared';
import { Prisma, Role } from '@prisma/client';

import { prisma } from '../db.js';
import { detectDocumentType } from '../files/fileType.js';
import { buildStorageKey, getDownloadUrl as getS3DownloadUrl, objectStorage } from '../files/s3.service.js';
import type { ReceivedBody } from '../files/uploadBody.js';
import { logWithContext } from '../observability/logger.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError, ScopeDeniedError, StorageUnavailableError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';
import { assertCustomerInScope, assertFileInScope } from './scopeGuard.js';

const DOWNLOAD_URL_TTL_SECONDS = 300;

const assertDocumentAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

// The storage key is always rooted at the customer — §18. If the caller only
// gave a fileId, the owning customer is resolved from the receivable file.
// §13.1: the owner must be in the caller's scope — the file's scope when a
// fileId is given (stricter than the customer's: a customer's other files may
// be assigned elsewhere), otherwise the customer's.
const resolveOwnerInScope = async (
  auth: AuthContext,
  input: { customerId?: string | undefined; fileId?: string | undefined },
): Promise<string> => {
  if (input.fileId) {
    const file = await assertFileInScope(prisma, auth, input.fileId);
    if (input.customerId !== undefined && input.customerId !== file.customerId) {
      throw new DomainError('DOCUMENT_OWNER_MISMATCH', 'fileId does not belong to the given customerId');
    }
    return file.customerId;
  }
  if (input.customerId) {
    await assertCustomerInScope(prisma, auth, input.customerId);
    return input.customerId;
  }
  throw new DomainError('DOCUMENT_MISSING_OWNER', 'Either customerId or fileId is required');
};

export type DocumentDto = {
  id: string;
  fileId: string | null;
  customerId: string | null;
  type: string;
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  uploadedById: string;
  uploadedAt: Date;
};

// Never includes storageKey — a private bucket key is not something a caller
// needs; downloads go through getDownloadUrl by id (§18).
const documentDtoSelect = {
  id: true,
  fileId: true,
  customerId: true,
  type: true,
  fileName: true,
  sizeBytes: true,
  mimeType: true,
  sha256: true,
  uploadedById: true,
  uploadedAt: true,
} as const satisfies Prisma.DocumentSelect;

// ══════════ Upload — §18, §37, §6.3 ══════════
// The only way a document enters the system. In order:
//   1. the owner (customer, or file) must be in the caller's scope — checked
//      before a single byte of the body is read;
//   2. the body is read with a hard cap (readBody: 413 beyond it), hashed as
//      it streams;
//   3. the extension must be an accepted type, the declared Content-Type
//      must match it, and the file's own leading bytes must say the same
//      (422 otherwise — a renamed .exe is not a PDF);
//   4. the client's SHA-256 must equal the one computed here (422);
//   5. the bytes go to storage under a server-built key
//      ({customerId}/{documentId}.{ext}, never the user's file name);
//   6. only then are the Document row and its audit entry written, in one
//      transaction — and if that fails the stored object is removed, so
//      storage never holds a file the database doesn't know about.
export const uploadDocument = async (
  auth: AuthContext,
  input: UploadDocumentQueryInput,
  declaredContentType: string | undefined,
  readBody: (maxBytes: number) => Promise<ReceivedBody>,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<DocumentDto> => {
  assertDocumentAccess(auth);
  const customerId = await resolveOwnerInScope(auth, input);

  const extension = documentExtensionOf(input.fileName);
  if (!(extension in DOCUMENT_TYPES_BY_EXTENSION)) {
    throw new DomainError('DOCUMENT_TYPE_NOT_ALLOWED', 'Only PDF, JPEG and PNG documents are accepted');
  }
  const expectedMime = DOCUMENT_TYPES_BY_EXTENSION[extension as DocumentExtension];
  const declared = declaredContentType?.split(';')[0]?.trim().toLowerCase();
  if (declared !== expectedMime) {
    throw new DomainError('DOCUMENT_TYPE_MISMATCH', `Content-Type must be ${expectedMime} for a .${extension} file`);
  }

  const body = await readBody(DOCUMENT_MAX_BYTES);
  if (body.sizeBytes === 0) {
    throw new DomainError('DOCUMENT_EMPTY', 'The uploaded file is empty');
  }
  const detected = detectDocumentType(body.buffer.subarray(0, 16));
  if (detected !== expectedMime) {
    throw new DomainError(
      'DOCUMENT_TYPE_MISMATCH',
      `The file's contents are not a ${expectedMime} file (detected: ${detected ?? 'unrecognised'})`,
    );
  }
  if (body.sha256 !== input.sha256) {
    throw new DomainError('DOCUMENT_HASH_MISMATCH', 'The file changed in transit: its SHA-256 does not match the one declared');
  }

  const documentId = randomUUID();
  const storageKey = buildStorageKey(customerId, documentId, extension);
  try {
    await objectStorage.put(storageKey, body.buffer, expectedMime, body.sha256);
  } catch (err) {
    throw new StorageUnavailableError(err instanceof Error ? err.message : 'upload failed');
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data: {
          id: documentId,
          type: input.type,
          fileName: input.fileName,
          storageKey,
          sizeBytes: body.sizeBytes,
          mimeType: expectedMime,
          sha256: body.sha256,
          uploadedById: auth.userId,
          customerId,
          ...(input.fileId !== undefined ? { fileId: input.fileId } : {}),
        },
        select: documentDtoSelect,
      });
      await writeAuditLog(tx, trace, {
        userId: auth.userId,
        action: 'document.upload',
        entityType: 'Document',
        entityId: created.id,
        newValue: { type: input.type, fileName: input.fileName, sizeBytes: body.sizeBytes, mimeType: expectedMime, sha256: body.sha256 },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return created;
    });
  } catch (err) {
    await objectStorage.remove(storageKey).catch((removeErr: unknown) => {
      // The row was not written; an orphaned object is harmless but noted.
      logWithContext('error', 'failed to remove orphaned document object', {
        storageKey,
        error: removeErr instanceof Error ? removeErr.message : removeErr,
      });
    });
    throw err;
  }
};

export type DocumentSearchResult = { items: DocumentDto[]; total: number; page: number; pageSize: number };

// Never returns storageKey — that's a private S3 key, not something the
// list view needs; a caller downloads via getDownloadUrl by documentId,
// which is the only place a storage key ever gets turned into a URL (§18).
// Scoped through whichever of customerId/fileId was given (searchDocumentSchema
// requires at least one) — unlike requestUploadUrl/registerDocument/
// getDownloadUrl above, which don't scope-check by branch at all.
export const searchDocuments = async (auth: AuthContext, query: SearchDocumentInput): Promise<DocumentSearchResult> => {
  assertDocumentAccess(auth);

  if (query.customerId) {
    const customer = await prisma.customer.findFirst({ where: { id: query.customerId, ...customerScopeFilter(auth) } });
    if (!customer) {
      throw new NotFoundError('Customer not found');
    }
  }
  if (query.fileId) {
    const file = await prisma.receivableFile.findFirst({ where: { id: query.fileId, ...fileScopeFilter(auth) } });
    if (!file) {
      throw new NotFoundError('Receivable file not found');
    }
  }

  const where: Prisma.DocumentWhereInput = {
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.fileId ? { fileId: query.fileId } : {}),
  };

  const [items, total] = await prisma.$transaction([
    prisma.document.findMany({
      where,
      select: documentDtoSelect,
      orderBy: { uploadedAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.document.count({ where }),
  ]);

  return { items, total, page: query.page, pageSize: query.pageSize };
};

export type DownloadUrlResult = { downloadUrl: string; expiresInSeconds: number };

// CRITICAL (§18, §37): every issuance of a download URL writes a
// DocumentAccess row and an audit entry, in the same transaction, before the
// URL is returned to the caller.
export const getDownloadUrl = async (
  auth: AuthContext,
  documentId: string,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<DownloadUrlResult> => {
  assertDocumentAccess(auth);

  const document = await prisma.document.findUnique({ where: { id: documentId } });
  if (!document) {
    throw new NotFoundError('Document not found');
  }
  // §13.1 — before any URL is signed or DocumentAccess row written. File
  // scope when the document hangs off a file, else its customer's; a
  // document with neither owner is visible only to all-branch roles.
  if (document.fileId) {
    await assertFileInScope(prisma, auth, document.fileId);
  } else if (document.customerId) {
    await assertCustomerInScope(prisma, auth, document.customerId);
  } else if (Object.keys(fileScopeFilter(auth)).length > 0) {
    throw new ScopeDeniedError('Document', documentId);
  }

  const downloadUrl = await getS3DownloadUrl(document.storageKey);

  await prisma.$transaction(async (tx) => {
    await tx.documentAccess.create({
      data: {
        documentId,
        userId: auth.userId,
        ip: meta.ip,
      },
    });

    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'document.download',
      entityType: 'Document',
      entityId: documentId,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  });

  return { downloadUrl, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS };
};
