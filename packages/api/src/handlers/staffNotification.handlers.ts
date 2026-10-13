import type { IdParamInput, StaffNotificationListQuery } from '@alacak-takip/shared';
import type { Request, Response } from 'express';

import { UnauthorizedError } from '../security/errors.js';
import { listStaffNotifications, markAllStaffNotificationsRead, markStaffNotificationRead } from '../services/staffNotification.service.js';

const requireAuth = (req: Request) => {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
};

export const listStaffNotificationsHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await listStaffNotifications(auth, req.query as unknown as StaffNotificationListQuery));
};

export const markStaffNotificationReadHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  const { id } = req.params as unknown as IdParamInput;
  res.status(200).json(await markStaffNotificationRead(auth, id, new Date()));
};

export const markAllStaffNotificationsReadHandler = async (req: Request, res: Response): Promise<void> => {
  const auth = requireAuth(req);
  res.status(200).json(await markAllStaffNotificationsRead(auth, new Date()));
};
