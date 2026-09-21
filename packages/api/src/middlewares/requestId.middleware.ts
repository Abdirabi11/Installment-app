import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { als } from './traceContext.js';

const HEADER = 'x-request-id';

export const requestIdMiddleware: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const incoming = req.header(HEADER);
  const requestId = incoming && incoming.length > 0 ? incoming : randomUUID();
  res.setHeader('X-Request-Id', requestId);
  als.run({ requestId }, () => next());
};
