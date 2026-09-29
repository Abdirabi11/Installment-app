import type { CreateCustomerInput, IdParamInput, SearchCustomerInput, UpdateCustomerInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { createCustomer, getCustomerById, searchCustomers, updateCustomer } from '../services/customer.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

const requestMeta = (req: Request) => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

export const createCustomerHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as CreateCustomerInput;
  const customer = await createCustomer(auth, input, getTraceContext(), requestMeta(req));
  res.status(201).json(customer);
};

export const updateCustomerHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const input = req.body as UpdateCustomerInput;
  const customer = await updateCustomer(auth, id, input, getTraceContext(), requestMeta(req));
  res.status(200).json(customer);
};

export const getCustomerHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const customer = await getCustomerById(auth, id);
  res.status(200).json(customer);
};

export const searchCustomersHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as SearchCustomerInput;
  const result = await searchCustomers(auth, query);
  res.status(200).json(result);
};

export const searchCustomersByBodyHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const result = await searchCustomers(auth, req.body as SearchCustomerInput);
  res.status(200).json(result);
};
