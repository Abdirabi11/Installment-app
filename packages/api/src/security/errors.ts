export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

// 400 — the request is well-formed but asks for something that can never be
// right for this record: a reduction above the open balance, a write-off
// confirmed with the wrong file number, a new due date in the past. Unlike
// DomainError (422), retrying it unchanged can never succeed.
export class BadRequestError extends DomainError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'BadRequestError';
  }
}

// 409 — the request is valid but collides with a record that already
// exists (e.g. a customer whose TCKN, VKN or phone is already registered).
// details travel to the client, so they must never carry raw PII.
export class ConflictError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class ForbiddenError extends Error {
  // Defaults to the generic 'FORBIDDEN' code every pre-existing call site
  // relies on; rbac.middleware.ts is the only caller that passes a specific
  // RbacDenialReason, so a client can tell a missing permission grant
  // (PERMISSION_MISSING) from an ineligible role without parsing the
  // free-text message.
  constructor(
    message: string,
    public readonly code: string = 'FORBIDDEN',
  ) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

// §13.1 — the target row exists but lies outside the caller's branch /
// assignment scope. Distinct from a plain ForbiddenError so the error
// middleware can write the §14 "failed authorization attempt" security
// event *after* the business transaction has rolled back (an audit row
// written inside that transaction would roll back with it).
export class ScopeDeniedError extends ForbiddenError {
  constructor(
    public readonly entityType: string,
    public readonly entityId: string,
  ) {
    super(`${entityType} is outside your authorized scope`, 'OUT_OF_SCOPE');
    this.name = 'ScopeDeniedError';
  }
}

// §6.3 size caps — a request body over the allowed size. Answered 413 with
// Connection: close so the server stops receiving the rest of the body.
export class PayloadTooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`Upload exceeds the ${maxBytes}-byte limit`);
    this.name = 'PayloadTooLargeError';
  }
}

// Object storage (S3/MinIO) failed — the operation did not happen.
export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}

// A dependency the request needs is switched off or not answering (e.g. the
// AI model provider). Answered 503 with a code the client can branch on —
// the agent falls back to filling the form by hand.
export class ServiceUnavailableError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceUnavailableError';
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class UnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

// 429 for a limit a service enforces itself (not an express-rate-limit
// middleware): e.g. too many wrong password confirmations. retryAfterSeconds
// becomes the Retry-After header.
export class TooManyRequestsError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryAfterSeconds: number,
  ) {
    super(message);
    this.name = 'TooManyRequestsError';
  }
}
