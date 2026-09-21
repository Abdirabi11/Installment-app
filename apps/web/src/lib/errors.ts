import { isAxiosError } from 'axios';

// Mirrors packages/api/src/middlewares/error.middleware.ts's ErrorBody —
// every error response from the API has this exact shape.
export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

const isApiErrorBody = (data: unknown): data is ApiErrorBody =>
  typeof data === 'object' &&
  data !== null &&
  'error' in data &&
  typeof (data as { error: unknown }).error === 'object' &&
  (data as { error: { message?: unknown } }).error !== null &&
  typeof (data as { error: { message?: unknown } }).error.message === 'string';

// A single place to turn "whatever axios threw" into a string a form can
// show next to its fields, instead of every call site re-deriving it.
export const getApiErrorMessage = (error: unknown, fallback = 'Something went wrong. Please try again.'): string => {
  if (isAxiosError(error) && isApiErrorBody(error.response?.data)) {
    return error.response.data.error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return fallback;
};
