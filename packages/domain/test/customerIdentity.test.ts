import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  decideBranchAccessGrant,
  decideBranchAccessRevoke,
  isFileBranchAuthorized,
  phoneKey,
} from '../src/customer/index.js';

describe('phoneKey — one Turkish mobile number, every common spelling', () => {
  const same = [
    '05321234567',
    '0532 123 45 67',
    '0 (532) 123-45-67',
    '5321234567',
    '532.123.45.67',
    '+905321234567',
    '+90 532 123 45 67',
    '905321234567',
    '00905321234567',
    '0090 532 123 45 67',
    '  +90 532 123 4567  ',
  ];

  it.each(same)('%s → +905321234567', (spelling) => {
    expect(phoneKey(spelling)).toBe('+905321234567');
  });

  it('a landline normalises the same way (11 digits starting 0)', () => {
    expect(phoneKey('0212 444 10 13')).toBe('+902124441013');
    expect(phoneKey('+90 212 444 10 13')).toBe('+902124441013');
  });

  it('different numbers never share a key', () => {
    expect(phoneKey('05321234567')).not.toBe(phoneKey('05321234568'));
    expect(phoneKey('05321234567')).not.toBe(phoneKey('05331234567'));
  });

  it('a foreign number keeps its own country code', () => {
    expect(phoneKey('+44 20 7946 0958')).toBe('+442079460958');
    expect(phoneKey('0044 20 7946 0958')).toBe('+442079460958');
    expect(phoneKey('+49 30 1234567')).toBe('+49301234567');
  });

  it('a number that fits no rule keeps its digits as they are', () => {
    expect(phoneKey('123456789')).toBe('123456789');
    expect(phoneKey('1234567890123')).toBe('1234567890123');
  });

  it('no digits → null (never unique-checked)', () => {
    expect(phoneKey('')).toBeNull();
    expect(phoneKey(' - () ')).toBeNull();
  });

  it('property: formatting characters never change the key', () => {
    const digits = fc.stringOf(fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'), { minLength: 10, maxLength: 15 });
    const sep = fc.constantFrom('', ' ', '-', '.', '(', ')');
    fc.assert(
      fc.property(digits, fc.array(sep, { minLength: 15, maxLength: 15 }), (d, seps) => {
        const decorated = d
          .split('')
          .map((ch, i) => `${ch}${seps[i] ?? ''}`)
          .join('');
        expect(phoneKey(decorated)).toBe(phoneKey(d));
      }),
    );
  });

  it('property: idempotent — the key of a key is the key', () => {
    const digits = fc.stringOf(fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'), { minLength: 1, maxLength: 15 });
    fc.assert(
      fc.property(digits, fc.boolean(), (d, plus) => {
        const k = phoneKey(plus ? `+${d}` : d);
        if (k !== null && k.startsWith('+')) expect(phoneKey(k)).toBe(k);
      }),
    );
  });

  it('property: every national spelling of a 10-digit number shares one key', () => {
    const nsn = fc.stringOf(fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9'), { minLength: 9, maxLength: 9 }).map((s) => `5${s}`);
    fc.assert(
      fc.property(nsn, (n) => {
        const k = `+90${n}`;
        expect(phoneKey(n)).toBe(k);
        expect(phoneKey(`0${n}`)).toBe(k);
        expect(phoneKey(`90${n}`)).toBe(k);
        expect(phoneKey(`0090${n}`)).toBe(k);
        expect(phoneKey(`+90${n}`)).toBe(k);
      }),
    );
  });
});

describe('decideBranchAccessGrant', () => {
  const base = { homeBranchId: 'A', targetBranchId: 'B', targetBranchActive: true, activeGrantBranchIds: [] as string[] };

  it('grants another active branch', () => {
    expect(decideBranchAccessGrant(base)).toEqual({ ok: true, value: true });
  });

  it('refuses the home branch itself', () => {
    expect(decideBranchAccessGrant({ ...base, targetBranchId: 'A' })).toEqual({ ok: false, error: 'TARGET_IS_HOME_BRANCH' });
  });

  it('refuses a second active grant for the same branch', () => {
    expect(decideBranchAccessGrant({ ...base, activeGrantBranchIds: ['C', 'B'] })).toEqual({ ok: false, error: 'ALREADY_GRANTED' });
  });

  it('an active grant to a different branch does not block', () => {
    expect(decideBranchAccessGrant({ ...base, activeGrantBranchIds: ['C'] })).toEqual({ ok: true, value: true });
  });

  it('refuses an inactive branch', () => {
    expect(decideBranchAccessGrant({ ...base, targetBranchActive: false })).toEqual({ ok: false, error: 'BRANCH_INACTIVE' });
  });

  it('home-branch check comes first (a home branch is never "already granted")', () => {
    expect(decideBranchAccessGrant({ ...base, targetBranchId: 'A', activeGrantBranchIds: ['A'] })).toEqual({
      ok: false,
      error: 'TARGET_IS_HOME_BRANCH',
    });
  });
});

describe('decideBranchAccessRevoke', () => {
  it('revokes an active grant whose branch has no open file', () => {
    expect(decideBranchAccessRevoke({ revoked: false, openFilesInBranch: 0 })).toEqual({ ok: true, value: true });
  });

  it('refuses while the branch still holds a DRAFT or ACTIVE file', () => {
    expect(decideBranchAccessRevoke({ revoked: false, openFilesInBranch: 1 })).toEqual({ ok: false, error: 'BRANCH_HAS_OPEN_FILES' });
  });

  it('refuses a grant already revoked (a revoke is never repeated)', () => {
    expect(decideBranchAccessRevoke({ revoked: true, openFilesInBranch: 0 })).toEqual({ ok: false, error: 'ALREADY_REVOKED' });
    expect(decideBranchAccessRevoke({ revoked: true, openFilesInBranch: 3 })).toEqual({ ok: false, error: 'ALREADY_REVOKED' });
  });
});

describe('isFileBranchAuthorized', () => {
  it('the home branch may always open a file', () => {
    expect(isFileBranchAuthorized('A', 'A', [])).toBe(true);
  });

  it('a granted branch may open a file', () => {
    expect(isFileBranchAuthorized('B', 'A', ['B'])).toBe(true);
  });

  it('any other branch may not — whoever is asking', () => {
    expect(isFileBranchAuthorized('C', 'A', ['B'])).toBe(false);
    expect(isFileBranchAuthorized('B', 'A', [])).toBe(false);
  });
});
