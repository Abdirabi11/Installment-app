import { isAxiosError } from 'axios';

import type { ApiErrorBody } from './errors';






export const isStepUpRequiredError = (error: unknown): boolean =>
  isAxiosError(error) &&
  error.response?.status === 403 &&
  (error.response.data as ApiErrorBody | undefined)?.error?.code === 'STEP_UP_REQUIRED';



export class StepUpCancelledError extends Error {
  constructor() {
    super('Kimlik doğrulama iptal edildi; işlem yapılmadı.');
    this.name = 'StepUpCancelledError';
  }
}










export const withStepUp = async <T>(attempt: () => Promise<T>, requestStepUp: () => Promise<void>): Promise<T> => {
  try {
    return await attempt();
  } catch (err) {
    if (!isStepUpRequiredError(err)) throw err;
    await requestStepUp();
    return attempt();
  }
};
