import { randomUUID } from 'node:crypto';

import type { RegisterDocumentInput, RequestUploadUrlInput, SearchDocumentInput } from '@alacak-takip/shared';
import { Prisma, Role } from '@prisma/client';

import { prisma } from '../db.js';
import { buildStorageKey, getDownloadUrl as getS3DownloadUrl, getUploadUrl as getS3UploadUrl, verifyStoredObject } from '../files/s3.service.js';
import type { TraceContext } from '../middlewares/traceContext.js';
import type { AuthContext } from '../security/authContext.js';
import { DomainError, ForbiddenError, NotFoundError, ScopeDeniedError } from '../security/errors.js';
import { writeAuditLog } from './audit.service.js';
import { customerScopeFilter } from './customer.service.js';
import { fileScopeFilter } from './file.service.js';
import { assertCustomerInScope, assertFileInScope } from './scopeGuard.js';

const UPLOAD_URL_TTL_SECONDS = 300;
const DOWNLOAD_URL_TTL_SECONDS = 300;

const assertDocumentAccess = (auth: AuthContext): void => {
  if (auth.role === Role.SYSTEM_ADMIN) {
    throw new ForbiddenError('SYSTEM_ADMIN has no financial/customer data access');
  }
};

const extractExt = (fileName: string): string => {
  const idx = fileName.lastIndexOf('.');
  return idx > 0 && idx < fileName.length - 1 ? fileName.slice(idx + 1) : '';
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

export type UploadUrlResult = { documentId: string; storageKey: string; uploadUrl: string; expiresInSeconds: number };

export const requestUploadUrl = async (auth: AuthContext, input: RequestUploadUrlInput): Promise<UploadUrlResult> => {
  assertDocumentAccess(auth);
  const customerId = await resolveOwnerInScope(auth, input);
  const documentId = randomUUID();
  const storageKey = buildStorageKey(customerId, documentId, extractExt(input.fileName));
  const uploadUrl = await getS3UploadUrl(storageKey, input.mimeType);
  return { documentId, storageKey, uploadUrl, expiresInSeconds: UPLOAD_URL_TTL_SECONDS };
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

// The client uploads straight to S3 via the presigned URL, so this step is
// the API's only chance to verify what actually landed there — the object
// is re-fetched and its SHA-256/size recomputed server-side (§18, §37)
// rather than trusting the client's reported values.
export const registerDocument = async (
  auth: AuthContext,
  input: RegisterDocumentInput,
  trace: TraceContext | undefined,
  meta: { ip: string | null; userAgent: string | null },
): Promise<DocumentDto> => {
  assertDocumentAccess(auth);

  // §13.1 — the owner must be in scope, and the storage key must be exactly
  // the one requestUploadUrl issues for that owner and document id. The key
  // comes from the client, so without this an agent could register a
  // document on their own customer that points at another customer's
  // object, then download it through a scope check that passes.
  const customerId = await resolveOwnerInScope(auth, input);
  if (input.storageKey !== buildStorageKey(customerId, input.id, extractExt(input.fileName))) {
    throw new DomainError('DOCUMENT_STORAGE_KEY_MISMATCH', 'storageKey does not match the key issued for this document');
  }

  const verified = await verifyStoredObject(input.storageKey);
  if (verified.sha256 !== input.sha256) {
    throw new DomainError('DOCUMENT_HASH_MISMATCH', 'Uploaded object hash does not match the reported SHA-256');
  }
  if (verified.sizeBytes !== input.sizeBytes) {
    throw new DomainError('DOCUMENT_SIZE_MISMATCH', 'Uploaded object size does not match the reported size');
  }

  const document = await prisma.$transaction(async (tx) => {
    const created = await tx.document.create({
      data: {
        id: input.id,
        type: input.type,
        fileName: input.fileName,
        storageKey: input.storageKey,
        sizeBytes: verified.sizeBytes,
        mimeType: input.mimeType,
        sha256: verified.sha256,
        uploadedById: auth.userId,
        ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
        ...(input.fileId !== undefined ? { fileId: input.fileId } : {}),
      },
    });

    await writeAuditLog(tx, trace, {
      userId: auth.userId,
      action: 'document.upload',
      entityType: 'Document',
      entityId: created.id,
      newValue: {
        type: input.type,
        fileName: input.fileName,
        sizeBytes: verified.sizeBytes,
        mimeType: input.mimeType,
        sha256: verified.sha256,
      },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });

    return created;
  });

  return document;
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
      select: {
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
      },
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
