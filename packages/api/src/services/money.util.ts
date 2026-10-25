import { Prisma } from '@prisma/client';





export const decimalToMinorUnits = (value: Prisma.Decimal): bigint => BigInt(value.mul(100).toFixed(0));

export const minorUnitsToDecimal = (value: bigint): Prisma.Decimal => new Prisma.Decimal(value.toString()).div(100);
