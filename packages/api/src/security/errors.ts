export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export class ForbiddenError extends Error {
  // Defaults to the generic 'FORBIDDEN' code every pre-existing call site
  // relies on; rbac.middleware.ts is the only caller that passes a specific
  // RbacDenialReason, so a client can distinguish "you're not TOTP step-up
  // fresh" (STEP_UP_REQUIRED) from a flat-out denial without parsing the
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
