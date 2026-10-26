import { apiClient } from './api-client';
import type { FrontDeskCollection, FrontDeskInstallment, FrontDeskPage, FrontDeskWindow } from './front-desk-types';

// Banko Ekranı. No branch/staff parameters on purpose: the API scopes
// every list from the token (§13.1).
type Params = { window: FrontDeskWindow; page: number; pageSize: number };

export const getFrontDeskExpected = async (params: Params): Promise<FrontDeskPage<FrontDeskInstallment>> =>
  (await apiClient.get<FrontDeskPage<FrontDeskInstallment>>('/dashboard/front-desk/expected', { params })).data;

export const getFrontDeskCollected = async (params: Params): Promise<FrontDeskPage<FrontDeskCollection>> =>
  (await apiClient.get<FrontDeskPage<FrontDeskCollection>>('/dashboard/front-desk/collected', { params })).data;

export const getFrontDeskMissed = async (params: Params): Promise<FrontDeskPage<FrontDeskInstallment>> =>
  (await apiClient.get<FrontDeskPage<FrontDeskInstallment>>('/dashboard/front-desk/missed', { params })).data;
