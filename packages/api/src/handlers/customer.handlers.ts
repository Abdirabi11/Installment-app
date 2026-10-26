import type {
  CreateCustomerInput,
  CustomerBranchAccessParamInput,
  GrantCustomerBranchAccessInput,
  IdParamInput,
  RevokeCustomerBranchAccessInput,
  SearchCustomerInput,
  UpdateCustomerInput,
} from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { getTraceContext } from '../middlewares/traceContext.js';
import { UnauthorizedError } from '../security/errors.js';
import { createCustomer, getCustomerById, searchCustomers, updateCustomer } from '../services/customer.service.js';
import {
  grantCustomerBranchAccess,
  listCustomerBranchAccess,
  revokeCustomerBranchAccess,
} from '../services/customerBranchAccess.service.js';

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

// §13.1 shared customer profile — branch access grants.
export const listCustomerBranchAccessHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  res.status(200).json(await listCustomerBranchAccess(auth, id));
};

export const grantCustomerBranchAccessHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const input = req.body as GrantCustomerBranchAccessInput;
  res.status(201).json(await grantCustomerBranchAccess(auth, id, input, getTraceContext(), requestMeta(req)));
};

export const revokeCustomerBranchAccessHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id, accessId } = req.params as unknown as CustomerBranchAccessParamInput;
  const input = req.body as RevokeCustomerBranchAccessInput;
  res.status(200).json(await revokeCustomerBranchAccess(auth, id, accessId, input, getTraceContext(), requestMeta(req)));
};
