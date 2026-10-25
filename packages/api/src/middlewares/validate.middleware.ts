import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType, ZodTypeDef } from 'zod';





type ValidationTargets<TBody, TQuery, TParams, THeaders> = {
  body?: ZodType<TBody, ZodTypeDef, unknown>;
  query?: ZodType<TQuery, ZodTypeDef, unknown>;
  params?: ZodType<TParams, ZodTypeDef, unknown>;
  headers?: ZodType<THeaders, ZodTypeDef, unknown>;
};




export const validate = <TBody = unknown, TQuery = unknown, TParams = unknown, THeaders = unknown>(
  schemas: ValidationTargets<TBody, TQuery, TParams, THeaders>,
): RequestHandler => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (schemas.body) {
      req.body = schemas.body.parse(req.body);
    }
    if (schemas.query) {
      
      
      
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
      
      
      schemas.headers.parse(req.headers);
    }
    next();
  };
};
