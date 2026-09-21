// Shared across the domain package — allocate(), generateSchedule() and the
// state-transition guards all return this instead of throwing, so callers
// are forced to handle the failure case explicitly.
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
