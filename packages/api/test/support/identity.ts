import { randomInt } from 'node:crypto';

// §13.1: TCKN, VKN and the primary phone are unique among live customers,
// and fixture rows outlive a run in the test database (audit rows pin
// them). So every fixture customer gets its own numbers instead of a shared
// literal. Format only — the TCKN checksum is not validated (customer.ts).
const digits = (n: number): string => Array.from({ length: n }, () => randomInt(10)).join('');

export const uniqueTestPhone = (): string => `5${digits(9)}`;
export const uniqueTestTckn = (): string => `${randomInt(1, 10)}${digits(10)}`;
export const uniqueTestVkn = (): string => `${randomInt(1, 10)}${digits(9)}`;
