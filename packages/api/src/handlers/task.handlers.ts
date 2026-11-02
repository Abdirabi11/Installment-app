import type { CreateTaskInput, IdParamInput, SearchTaskInput, UpdateTaskInput } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { createTask, searchTasks, updateTask } from '../services/task.service.js';

const requestMeta = (req: Request) => ({ ip: req.ip ?? null, userAgent: req.header('user-agent') ?? null });

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const searchTasksHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const query = req.query as unknown as SearchTaskInput;
  const result = await searchTasks(auth, query);
  res.status(200).json(result);
};

export const createTaskHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const input = req.body as CreateTaskInput;
  const task = await createTask(auth, input, requestMeta(req));
  res.status(201).json(task);
};

export const updateTaskHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  const input = req.body as UpdateTaskInput;
  const task = await updateTask(auth, id, input, new Date(), requestMeta(req));
  res.status(200).json(task);
};
