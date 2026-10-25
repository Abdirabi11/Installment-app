export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}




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
  
  
  
  
  
  constructor(
    message: string,
    public readonly code: string = 'FORBIDDEN',
  ) {
    super(message);
    this.name = 'ForbiddenError';
  }
}






export class ScopeDeniedError extends ForbiddenError {
  constructor(
    public readonly entityType: string,
    public readonly entityId: string,
  ) {
    super(`${entityType} is outside your authorized scope`, 'OUT_OF_SCOPE');
    this.name = 'ScopeDeniedError';
  }
}



export class PayloadTooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`Upload exceeds the ${maxBytes}-byte limit`);
    this.name = 'PayloadTooLargeError';
  }
}


export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}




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
