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
