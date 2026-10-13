import { describe, expect, it } from 'vitest';

import { frontDeskWindow } from '../src/period/frontDeskWindow.js';

const d = (year: number, month: number, day: number) => ({ year, month, day });

describe('frontDeskWindow', () => {
  it('TODAY is just today, in either direction', () => {
    expect(frontDeskWindow(d(2026, 10, 11), 'TODAY', 'AHEAD')).toEqual({ from: d(2026, 10, 11), to: d(2026, 10, 11) });
    expect(frontDeskWindow(d(2026, 10, 11), 'TODAY', 'BEHIND')).toEqual({ from: d(2026, 10, 11), to: d(2026, 10, 11) });
  });

  it('WEEK ahead is today plus the next six days (7 days inclusive)', () => {
    expect(frontDeskWindow(d(2026, 10, 11), 'WEEK', 'AHEAD')).toEqual({ from: d(2026, 10, 11), to: d(2026, 10, 17) });
  });

  it('WEEK behind is the last six days plus today', () => {
    expect(frontDeskWindow(d(2026, 10, 11), 'WEEK', 'BEHIND')).toEqual({ from: d(2026, 10, 5), to: d(2026, 10, 11) });
  });

  it('crosses month and year ends, and leap February', () => {
    expect(frontDeskWindow(d(2026, 12, 29), 'WEEK', 'AHEAD').to).toEqual(d(2027, 1, 4));
    expect(frontDeskWindow(d(2027, 1, 3), 'WEEK', 'BEHIND').from).toEqual(d(2026, 12, 28));
    expect(frontDeskWindow(d(2028, 2, 26), 'WEEK', 'AHEAD').to).toEqual(d(2028, 3, 3));
    expect(frontDeskWindow(d(2028, 3, 2), 'WEEK', 'BEHIND').from).toEqual(d(2028, 2, 25));
  });
});
