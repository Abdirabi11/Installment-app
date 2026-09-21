import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType, ZodTypeDef } from 'zod';

// Input is deliberately `unknown`, not TBody: schemas that `.transform()` or
// `.brand()` (e.g. a minor-units string -> bigint, or a branded Currency)
// have an _input type that differs from their output. Pinning Input=Output
// here (Zod's default) would reject exactly those schemas at the call site.
type ValidationTargets<TBody, TQuery, TParams, THeaders> = {
  body?: ZodType<TBody, ZodTypeDef, unknown>;
  query?: ZodType<TQuery, ZodTypeDef, unknown>;
  params?: ZodType<TParams, ZodTypeDef, unknown>;
  headers?: ZodType<THeaders, ZodTypeDef, unknown>;
};

// Every request body, query and param is parsed by Zod before it reaches a
// service — see ARCHITECTURE.md §6.3. Parsed values replace the raw input so
// downstream handlers only ever see validated, typed data.
export const validate = <TBody = unknown, TQuery = unknown, TParams = unknown, THeaders = unknown>(
  schemas: ValidationTargets<TBody, TQuery, TParams, THeaders>,
): RequestHandler => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (schemas.body) {
      req.body = schemas.body.parse(req.body);
    }
    if (schemas.query) {
      // Express 5 makes req.query a read-only getter that re-parses req.url
      // on every access, so `Object.assign(req.query, ...)` silently mutates
      // a throwaway object. Redefine the property on this request instance.
      const parsedQuery: unknown = schemas.query.parse(req.query);
      Object.defineProperty(req, 'query', {
        value: parsedQuery,
        configurable: true,
        enumerable: true,
        writable: true,
      });
    }
    if (schemas.params) {
      req.params = schemas.params.parse(req.params) as typeof req.params;
    }
    if (schemas.headers) {
      // Only validated, never reassigned — req.headers carries Node/Express
      // internals (host, connection, etc.) a schema shouldn't have to model.
      schemas.headers.parse(req.headers);
    }
    next();
  };
};
