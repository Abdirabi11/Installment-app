import { FINANCIAL_AUDIT_ACTIONS, type FinancialAuditAction } from '@alacak-takip/shared';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { parseLiraDecimal, parseMinorUnits, presentFinancialAuditRow } from '../src/audit/financialAudit.js';

// newValue shapes below are copied from what the services actually write
// (collection.service, financial.service, fileLifecycle.service,
// plan.service, file.service and the DEBT backfill migration).
const row = (action: FinancialAuditAction, newValue: unknown, extra: { note?: string | null; entityAmount?: bigint | null } = {}) =>
  presentFinancialAuditRow({ action, newValue, note: extra.note ?? null, entityAmount: extra.entityAmount ?? null });

describe('parseMinorUnits', () => {
  it('reads a kuruş string exactly', () => {
    expect(parseMinorUnits('500000')).toBe(500000n);
    expect(parseMinorUnits('0')).toBe(0n);
    expect(parseMinorUnits('123456789012345678901234567890')).toBe(123456789012345678901234567890n);
  });

  it('refuses anything that is not a plain non-negative integer string', () => {
    for (const bad of ['-100', '10.50', '1e5', ' 100', '100 ', '', 'abc', '0x10']) {
      expect(parseMinorUnits(bad), bad).toBeNull();
    }
    for (const bad of [100, 100n, null, undefined, {}, []]) {
      expect(parseMinorUnits(bad)).toBeNull();
    }
  });

  it('round-trips every non-negative bigint', () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: 10n ** 30n }), (n) => parseMinorUnits(n.toString()) === n));
  });
});

describe('parseLiraDecimal', () => {
  it('converts lira decimals to kuruş with no float', () => {
    expect(parseLiraDecimal('1000.00')).toBe(100000n);
    expect(parseLiraDecimal('1000.5')).toBe(100050n);
    expect(parseLiraDecimal('1000')).toBe(100000n);
    expect(parseLiraDecimal('0.01')).toBe(1n);
    expect(parseLiraDecimal('0.10')).toBe(10n);
    // 0.1 + 0.2 territory: exact.
    expect(parseLiraDecimal('90071992547409.93')).toBe(9007199254740993n);
  });

  it('refuses more than two decimals, signs and junk', () => {
    for (const bad of ['1.234', '-5.00', '.50', '5.', '1,000.00', '', 'NaN']) {
      expect(parseLiraDecimal(bad), bad).toBeNull();
    }
    expect(parseLiraDecimal(1000)).toBeNull();
  });

  it('agrees with kuruş for every amount', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 20n }), (kurus) => {
        const lira = `${kurus / 100n}.${(kurus % 100n).toString().padStart(2, '0')}`;
        return parseLiraDecimal(lira) === kurus;
      }),
    );
  });
});

describe('presentFinancialAuditRow', () => {
  it('collection.post: amount, allocations touched and mode', () => {
    expect(
      row('collection.post', {
        mode: 'AUTO',
        amount: '500000',
        fileId: 'f',
        paidAt: '2026-10-02',
        remainder: '0',
        allocations: [{ amount: '250000' }, { amount: '250000' }],
      }),
    ).toEqual({ amount: 500000n, reason: null, details: { allocationCount: 2, mode: 'AUTO' } });
  });

  it('collection.cancel: the amount is the cancelled collection’s, the reason is the one given', () => {
    expect(
      row(
        'collection.cancel',
        { reason: 'posted to the wrong file', cancelledAt: '2026-09-30T13:28:29Z', voidedAdvances: [], reversedAllocations: [{ amount: '10000' }] },
        { entityAmount: 10000n },
      ),
    ).toEqual({ amount: 10000n, reason: 'posted to the wrong file', details: { allocationCount: 1 } });
  });

  it('collection.correct: the replacement’s amount and the collection it replaced', () => {
    expect(
      row('collection.correct', { reason: 'Tutar yanlış girilmişti', replacesId: 'old-id' }, { entityAmount: 75000n }),
    ).toEqual({ amount: 75000n, reason: 'Tutar yanlış girilmişti', details: { replacesCollectionId: 'old-id' } });
  });

  it('refund.issue: amount and reason from the refund', () => {
    expect(
      row('refund.issue', { amount: '75000', fileId: 'f', reason: 'Fazla ödeme iadesi', currency: 'TRY', customerId: 'c' }),
    ).toEqual({ amount: 75000n, reason: 'Fazla ödeme iadesi', details: {} });
  });

  it('advance.apply: the applied amount', () => {
    expect(
      row('advance.apply', { fileId: 'f', allocations: [{ amount: '500000' }], collectionId: 'c', appliedAmount: '500000' }),
    ).toEqual({ amount: 500000n, reason: null, details: { allocationCount: 1 } });
  });

  it('file.create: the file total, plus the down payment only when there is one', () => {
    expect(row('file.create', { fileNo: 'ALC-2026-000001', totalAmount: '3600000', downPayment: '0' })).toEqual({
      amount: 3600000n,
      reason: null,
      details: {},
    });
    expect(row('file.create', { fileNo: 'ALC-2026-000002', totalAmount: '5400000', downPayment: '900000' })).toEqual({
      amount: 5400000n,
      reason: null,
      details: { downPayment: '900000' },
    });
  });

  it('file.cancel: the debt reversed, with the reason from the note', () => {
    expect(
      row('file.cancel', { status: 'CANCELLED', debtReversed: '90000', plansCancelled: 1 }, { note: 'Yanlış müşteriye açılmış dosya' }),
    ).toEqual({ amount: 90000n, reason: 'Yanlış müşteriye açılmış dosya', details: {} });
  });

  it('plan.activate: the file total from its record, installments and down payment', () => {
    expect(
      row('plan.activate', { fileId: 'f', downPayment: '300000', installmentCount: 8, downPaymentCollectionId: 'c' }, { entityAmount: 2700000n }),
    ).toEqual({ amount: 2700000n, reason: null, details: { installmentCount: 8, downPayment: '300000' } });
  });

  it('ledger.debt_backfill: the migration’s lira decimal becomes kuruş', () => {
    expect(row('ledger.debt_backfill', { debit: '1000.00', entryType: 'DEBT' }, { note: 'DEBT ledger line backfilled' })).toEqual({
      amount: 100000n,
      reason: 'DEBT ledger line backfilled',
      details: {},
    });
  });

  it('newValue.reason wins over the note; a blank reason or note counts as none', () => {
    expect(row('refund.issue', { amount: '1', reason: 'from body' }, { note: 'from note' }).reason).toBe('from body');
    expect(row('refund.issue', { amount: '1', reason: '   ' }, { note: 'from note' }).reason).toBe('from note');
    expect(row('refund.issue', { amount: '1' }, { note: '  ' }).reason).toBeNull();
  });

  it('a malformed historical row yields nulls instead of throwing', () => {
    const shapes: unknown[] = [null, undefined, 'text', 42, [], { amount: 500000 }, { amount: '-5' }, { allocations: 'x' }];
    for (const action of FINANCIAL_AUDIT_ACTIONS) {
      for (const newValue of shapes) {
        const out = row(action, newValue);
        expect(out.amount === null || out.amount >= 0n, `${action} ${JSON.stringify(newValue)}`).toBe(true);
        expect(out.details.allocationCount).toBeUndefined(); // none of these shapes carries an array
      }
    }
    expect(row('collection.post', { amount: 500000 }).amount).toBeNull();
    expect(row('ledger.debt_backfill', { debit: 1000 }).amount).toBeNull();
  });

  it('never emits undefined-valued detail keys', () => {
    for (const action of FINANCIAL_AUDIT_ACTIONS) {
      const out = row(action, {});
      for (const v of Object.values(out.details)) expect(v).not.toBeUndefined();
    }
  });

  it('covers every financial action', () => {
    for (const action of FINANCIAL_AUDIT_ACTIONS) {
      expect(() => row(action, {})).not.toThrow();
    }
  });
});
