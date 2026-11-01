import pino from 'pino';

import { env } from '../config/env.js';
import { als } from '../middlewares/traceContext.js';

export const logger = pino({
  level: env.NODE_ENV === 'production' ? 'info' : 'debug',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'passwordHash',
      // Never logged in the first place (the middleware strips it from the
      // body before anything else sees it); redacted here as a backstop.
      'confirmPassword',
      '*.confirmPassword',
      'req.body.confirmPassword',
      'nationalIdEnc',
      'passportEnc',
      'taxNoEnc',
    ],
    remove: true,
  },
});

type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

// The request path for logs — never the query string. Query parameters can
// carry personal data (KVKK); logs are not encrypted and outlive requests.
export const loggableRoute = (originalUrl: string): string => originalUrl.split('?', 1)[0] ?? '';

export const logWithContext = (level: Level, msg: string, data?: object): void => {
  logger[level]({ ...als.getStore(), ...data }, msg);
};
