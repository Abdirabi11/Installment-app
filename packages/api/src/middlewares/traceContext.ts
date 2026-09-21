import { AsyncLocalStorage } from 'node:async_hooks';

export type TraceContext = {
  requestId: string;
  userId?: string;
};

export const als = new AsyncLocalStorage<TraceContext>();

export const getTraceContext = (): TraceContext | undefined => als.getStore();
