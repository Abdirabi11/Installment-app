import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { logWithContext } from '../observability/logger.js';

export const responseTimeMiddleware: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    logWithContext('info', 'request completed', {
      route: req.originalUrl,
      method: req.method,
      statusCode: res.statusCode,
      durationMs,
    });
  });
  next();
};
