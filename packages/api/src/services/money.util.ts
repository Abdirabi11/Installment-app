import { Prisma } from '@prisma/client';

// The database stores money as numeric(18,2) major-unit decimal (e.g.
// 1234.56 TRY); application code treats money as bigint minor units — kuruş
// (e.g. 123456n) — §4.1. This module is the only place that crosses that
// boundary, and it does so without ever routing through a JS float.
export const decimalToMinorUnits = (value: Prisma.Decimal): bigint => BigInt(value.mul(100).toFixed(0));

export const minorUnitsToDecimal = (value: bigint): Prisma.Decimal => new Prisma.Decimal(value.toString()).div(100);
