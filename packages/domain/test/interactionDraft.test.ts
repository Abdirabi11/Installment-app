import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  formatLiraAmount,
  normalizeInteractionDraft,
  parseIsoLocalDate,
  parseLiraAmount,
  redactForLlm,
  type InteractionDraftContext,
  type RawInteractionDraft,
} from '../src/interactionDraft/interactionDraft.js';

const TODAY = { year: 2026, month: 10, day: 9 };
const ctx = (over: Partial<InteractionDraftContext> = {}): InteractionDraftContext => ({
  today: TODAY,
  maxPromiseDays: 90,
  outstanding: 8_400_000n, // 84.000,00 ₺
  noteRedacted: false,
  ...over,
});
const raw = (over: Partial<RawInteractionDraft> = {}): RawInteractionDraft => ({
  outcome: 'PROMISE_GIVEN',
  channel: 'PHONE',
  summary: 'Ayın 15inde ödeyecek, maaşı o gün yatıyor.',
  promise: { date: '2026-10-15', amount: '20000' },
  suggestedTask: { type: 'PROMISE_FOLLOWUP', dueDate: '2026-10-16', priority: 'NORMAL' },
  ...over,
});

describe('parseLiraAmount — decimal string to kuruş, no floats', () => {
  it.each([
    ['0', 0n],
    ['1', 100n],
    ['15000', 1_500_000n],
    ['15000.5', 1_500_050n],
    ['15000.50', 1_500_050n],
    ['15000.05', 1_500_005n],
    ['0.01', 1n],
    [' 250 ', 25_000n],
    ['9999999999999.99', 999_999_999_999_999n],
  ])('%s -> %s', (input, expected) => {
    expect(parseLiraAmount(input)).toBe(expected);
  });

  it.each([
    '',
    '15.000,00', // Turkish grouping — ambiguous, rejected
    '15,000',
    '15000,50',
    '15000.505', // sub-kuruş
    '-500',
    '+500',
    '1e4',
    '15 000',
    '15bin',
    '.50',
    '50.',
    'NaN',
    '10000000000000', // 14 digits: beyond any plausible promise
  ])('rejects %j', (input) => {
    expect(parseLiraAmount(input)).toBeNull();
  });

  it('round-trips every kuruş value exactly through formatLiraAmount (no float drift)', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 999_999_999_999_999n }), (kurus) => {
        expect(parseLiraAmount(formatLiraAmount(kurus))).toBe(kurus);
      }),
    );
  });
});

describe('formatLiraAmount', () => {
  it.each([
    [0n, '0.00'],
    [1n, '0.01'],
    [10n, '0.10'],
    [8_400_000n, '84000.00'],
    [1_500_050n, '15000.50'],
    [-250n, '-2.50'],
  ])('%s -> %s', (input, expected) => {
    expect(formatLiraAmount(input)).toBe(expected);
  });
});

describe('parseIsoLocalDate', () => {
  it('parses a valid date', () => {
    expect(parseIsoLocalDate('2026-10-15')).toEqual({ year: 2026, month: 10, day: 15 });
  });

  it('accepts 29 Feb only in a leap year', () => {
    expect(parseIsoLocalDate('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
    expect(parseIsoLocalDate('2027-02-29')).toBeNull();
  });

  it.each(['2026-10-32', '2026-13-01', '2026-00-10', '2026-04-31', '15.10.2026', '2026-10-15T00:00:00Z', '1999-12-31', '2101-01-01', ''])(
    'rejects %j',
    (input) => {
      expect(parseIsoLocalDate(input)).toBeNull();
    },
  );
});

describe('redactForLlm', () => {
  it('leaves an ordinary call note untouched', () => {
    const note = 'aradım, 15inde 20000 TL ödeyecek dedi, maaşı o gün yatıyor';
    expect(redactForLlm(note)).toEqual({ text: note, redacted: false });
  });

  it.each([
    ['TCKN 12345678901 teyit edildi', 'TCKN [TCKN] teyit edildi'],
    ['yeni numarası 0532 123 45 67', 'yeni numarası [TELEFON]'],
    ['yeni numarası 05321234567', 'yeni numarası [TELEFON]'],
    ['yeni numarası +90 532 123 45 67', 'yeni numarası [TELEFON]'],
    ['yeni numarası 5321234567', 'yeni numarası [TELEFON]'],
    ['IBAN TR33 0006 1005 1978 6457 8413 26 gönderildi', 'IBAN [IBAN] gönderildi'],
    ['IBAN TR330006100519786457841326', 'IBAN [IBAN]'],
    ['kart 4111 1111 1111 1111 ile', 'kart [KART] ile'],
    ['mail: ali.veli@example.com', 'mail: [E-POSTA]'],
  ])('%j', (input, expected) => {
    expect(redactForLlm(input)).toEqual({ text: expected, redacted: true });
  });

  it('does not touch amounts, dates or short numbers', () => {
    const note = '15.10.2026 tarihinde 84.000 TL borcun 2500,50 TL kısmını, 3 taksitte';
    expect(redactForLlm(note).redacted).toBe(false);
  });

  it('a TCKN starting with 5 is still a TCKN, not a phone number', () => {
    expect(redactForLlm('53212345678').text).toBe('[TCKN]');
  });
});

describe('normalizeInteractionDraft', () => {
  it('a clean proposal passes through with typed values and no warnings', () => {
    const d = normalizeInteractionDraft(raw(), ctx());
    expect(d).toEqual({
      outcome: 'PROMISE_GIVEN',
      channel: 'PHONE',
      summary: 'Ayın 15inde ödeyecek, maaşı o gün yatıyor.',
      promise: { promisedAt: { year: 2026, month: 10, day: 15 }, amount: 2_000_000n },
      suggestedTask: { type: 'PROMISE_FOLLOWUP', dueDate: { year: 2026, month: 10, day: 16 }, priority: 'NORMAL' },
      warnings: [],
    });
  });

  it('no promise and no task stay null', () => {
    const d = normalizeInteractionDraft(raw({ outcome: 'UNREACHABLE', promise: null, suggestedTask: null }), ctx());
    expect(d.promise).toBeNull();
    expect(d.suggestedTask).toBeNull();
    expect(d.warnings).toEqual([]);
  });

  describe('promise date', () => {
    it('today is allowed', () => {
      const d = normalizeInteractionDraft(raw({ promise: { date: '2026-10-09', amount: '100' } }), ctx());
      expect(d.promise?.promisedAt).toEqual(TODAY);
      expect(d.warnings).toEqual([]);
    });

    it('yesterday is dropped as PROMISE_DATE_IN_PAST', () => {
      const d = normalizeInteractionDraft(raw({ promise: { date: '2026-10-08', amount: '100' } }), ctx());
      expect(d.promise).toEqual({ promisedAt: null, amount: 10_000n });
      expect(d.warnings).toEqual(['PROMISE_DATE_IN_PAST']);
    });

    it('exactly maxPromiseDays out is allowed, one more day is PROMISE_DATE_TOO_FAR', () => {
      expect(normalizeInteractionDraft(raw({ promise: { date: '2027-01-07', amount: '100' } }), ctx()).promise?.promisedAt).toEqual({
        year: 2027,
        month: 1,
        day: 7,
      });
      const far = normalizeInteractionDraft(raw({ promise: { date: '2027-01-08', amount: '100' } }), ctx());
      expect(far.promise?.promisedAt).toBeNull();
      expect(far.warnings).toEqual(['PROMISE_DATE_TOO_FAR']);
    });

    it('an unparseable date is PROMISE_DATE_INVALID', () => {
      const d = normalizeInteractionDraft(raw({ promise: { date: '15 Ekim', amount: '100' } }), ctx());
      expect(d.promise?.promisedAt).toBeNull();
      expect(d.warnings).toEqual(['PROMISE_DATE_INVALID']);
    });

    it('no date given is PROMISE_DATE_MISSING', () => {
      const d = normalizeInteractionDraft(raw({ promise: { date: null, amount: '100' } }), ctx());
      expect(d.warnings).toEqual(['PROMISE_DATE_MISSING']);
    });
  });

  describe('promise amount', () => {
    it('no amount given is PROMISE_AMOUNT_MISSING, the date survives', () => {
      const d = normalizeInteractionDraft(raw({ promise: { date: '2026-10-15', amount: null } }), ctx());
      expect(d.promise).toEqual({ promisedAt: { year: 2026, month: 10, day: 15 }, amount: null });
      expect(d.warnings).toEqual(['PROMISE_AMOUNT_MISSING']);
    });

    it.each(['0', '0.00', '15.000,00', 'yirmi bin'])('%j is PROMISE_AMOUNT_INVALID', (amount) => {
      const d = normalizeInteractionDraft(raw({ promise: { date: '2026-10-15', amount } }), ctx());
      expect(d.promise?.amount).toBeNull();
      expect(d.warnings).toEqual(['PROMISE_AMOUNT_INVALID']);
    });

    it('exactly the outstanding balance is fine; one kuruş more is kept with PROMISE_EXCEEDS_BALANCE', () => {
      expect(normalizeInteractionDraft(raw({ promise: { date: '2026-10-15', amount: '84000' } }), ctx()).warnings).toEqual([]);
      const over = normalizeInteractionDraft(raw({ promise: { date: '2026-10-15', amount: '84000.01' } }), ctx());
      expect(over.promise?.amount).toBe(8_400_001n);
      expect(over.warnings).toEqual(['PROMISE_EXCEEDS_BALANCE']);
    });

    it('without a file (outstanding unknown) there is no balance check', () => {
      const d = normalizeInteractionDraft(raw({ promise: { date: '2026-10-15', amount: '999999' } }), ctx({ outstanding: null }));
      expect(d.warnings).toEqual([]);
    });
  });

  describe('suggested task', () => {
    it('a task due today is kept', () => {
      const d = normalizeInteractionDraft(raw({ suggestedTask: { type: 'OVERDUE_CALL', dueDate: '2026-10-09', priority: 'HIGH' } }), ctx());
      expect(d.suggestedTask?.dueDate).toEqual(TODAY);
    });

    it('a past due date is dropped as TASK_DATE_IN_PAST, type and priority survive', () => {
      const d = normalizeInteractionDraft(raw({ suggestedTask: { type: 'OVERDUE_CALL', dueDate: '2026-10-01', priority: 'HIGH' } }), ctx());
      expect(d.suggestedTask).toEqual({ type: 'OVERDUE_CALL', dueDate: null, priority: 'HIGH' });
      expect(d.warnings).toEqual(['TASK_DATE_IN_PAST']);
    });

    it('an unparseable due date is TASK_DATE_INVALID', () => {
      const d = normalizeInteractionDraft(raw({ suggestedTask: { type: 'OTHER', dueDate: 'yarın', priority: 'LOW' } }), ctx());
      expect(d.warnings).toEqual(['TASK_DATE_INVALID']);
    });

    it('no due date is simply null, not a warning', () => {
      const d = normalizeInteractionDraft(raw({ suggestedTask: { type: 'OTHER', dueDate: null, priority: 'LOW' } }), ctx());
      expect(d.suggestedTask?.dueDate).toBeNull();
      expect(d.warnings).toEqual([]);
    });
  });

  it('NOTE_REDACTED comes first and accumulates with other warnings', () => {
    const d = normalizeInteractionDraft(
      raw({ promise: { date: '2020-01-01', amount: '0' }, suggestedTask: { type: 'OTHER', dueDate: '2020-01-01', priority: 'LOW' } }),
      ctx({ noteRedacted: true }),
    );
    expect(d.warnings).toEqual(['NOTE_REDACTED', 'PROMISE_DATE_IN_PAST', 'PROMISE_AMOUNT_INVALID', 'TASK_DATE_IN_PAST']);
  });

  it('the summary is trimmed and capped at the interaction note limit', () => {
    expect(normalizeInteractionDraft(raw({ summary: '  ok  ' }), ctx()).summary).toBe('ok');
    expect(normalizeInteractionDraft(raw({ summary: 'x'.repeat(2500) }), ctx()).summary).toHaveLength(2000);
  });

  it('never returns a promise date outside [today, today + maxPromiseDays] nor a non-positive amount', () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date('2000-01-01'), max: new Date('2100-12-31') }),
        fc.bigInt({ min: 0n, max: 10_000_000_000n }),
        fc.integer({ min: 0, max: 365 }),
        (date, kurus, maxPromiseDays) => {
          const iso = date.toISOString().slice(0, 10);
          const lira = `${kurus / 100n}.${(kurus % 100n).toString().padStart(2, '0')}`;
          const d = normalizeInteractionDraft(raw({ promise: { date: iso, amount: lira } }), ctx({ maxPromiseDays }));
          const at = d.promise?.promisedAt;
          if (at) {
            const t = Date.UTC(at.year, at.month - 1, at.day);
            const lo = Date.UTC(TODAY.year, TODAY.month - 1, TODAY.day);
            expect(t).toBeGreaterThanOrEqual(lo);
            expect(t).toBeLessThanOrEqual(lo + maxPromiseDays * 86_400_000);
          }
          const amount = d.promise?.amount;
          if (amount !== null && amount !== undefined) expect(amount > 0n).toBe(true);
        },
      ),
    );
  });
});
