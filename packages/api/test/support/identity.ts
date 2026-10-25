import { randomInt } from 'node:crypto';





const digits = (n: number): string => Array.from({ length: n }, () => randomInt(10)).join('');

export const uniqueTestPhone = (): string => `5${digits(9)}`;
export const uniqueTestTckn = (): string => `${randomInt(1, 10)}${digits(10)}`;
export const uniqueTestVkn = (): string => `${randomInt(1, 10)}${digits(9)}`;
