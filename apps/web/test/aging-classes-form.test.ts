import { DEFAULT_AGING_CLASSES } from '@alacak-takip/shared';
import { describe, expect, it } from 'vitest';

import { agingClassEnds, buildAgingClasses } from '../src/lib/aging-classes-form';

describe('§20 settings form — buildAgingClasses', () => {
  it('round-trips the defaults', () => {
    const { classes, problems } = buildAgingClasses(agingClassEnds(DEFAULT_AGING_CLASSES));
    expect(problems).toEqual([]);
    expect(classes).toEqual(DEFAULT_AGING_CLASSES);
  });

  it('derives each start from the previous end, the last open-ended', () => {
    const { classes, problems } = buildAgingClasses(['2', '5', '10', '20', '45', '120', '']);
    expect(problems).toEqual([]);
    expect(classes.map((c) => [c.minDays, c.maxDays])).toEqual([
      [1, 2],
      [3, 5],
      [6, 10],
      [11, 20],
      [21, 45],
      [46, 120],
      [121, null],
    ]);
  });

  it('rejects an end before its start (would overlap)', () => {
    expect(buildAgingClasses(['3', '2', '15', '30', '60', '90', '']).problems.length).toBeGreaterThan(0);
  });

  it('rejects a missing or fractional end day', () => {
    expect(buildAgingClasses(['3', '', '15', '30', '60', '90', '']).problems).toContain('2. sınıf için bitiş günü girin.');
    expect(buildAgingClasses(['3', '7.5', '15', '30', '60', '90', '']).problems).toContain('2. sınıf için bitiş günü girin.');
  });
});
