import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { decimalToMinorUnits, minorUnitsToDecimal } from '../src/services/money.util.js';

describe('decimalToMinorUnits', () => {
  it('converts a major-unit decimal to bigint minor units', () => {
    expect(decimalToMinorUnits(new Prisma.Decimal('1234.56'))).toBe(123_456n);
  });

  it('handles a whole-number decimal', () => {
    expect(decimalToMinorUnits(new Prisma.Decimal('100.00'))).toBe(10_000n);
  });

  it('handles zero', () => {
    expect(decimalToMinorUnits(new Prisma.Decimal('0.00'))).toBe(0n);
  });

  it('handles very large amounts without float precision loss', () => {
    // Well beyond Number.MAX_SAFE_INTEGER (2^53-1 ≈ 9.007e15) once in kuruş.
    expect(decimalToMinorUnits(new Prisma.Decimal('123456789012345.67'))).toBe(12_345_678_901_234_567n);
  });
});

describe('minorUnitsToDecimal', () => {
  it('converts bigint minor units back to a major-unit decimal', () => {
    expect(minorUnitsToDecimal(123_456n).toFixed(2)).toBe('1234.56');
  });

  it('round-trips exactly for arbitrary values', () => {
    for (const kurus of [0n, 1n, 99n, 100n, 100_000_000n, 12_345_678_901_234_567n]) {
      expect(decimalToMinorUnits(minorUnitsToDecimal(kurus))).toBe(kurus);
    }
  });
});
