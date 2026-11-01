import { afterEach, describe, expect, it, vi } from 'vitest';

import { KPI_DEFS, formatKpi, type KpiContext } from '@/lib/dashboard-kpis';
import { readStoredView, resolveView, storeView, viewReceivableType, withView } from '@/lib/dashboard-view';
import { agingCustomersHref, collectionsHref, filesDueHref, filesHref, monthOutlookExpectedHref, monthOutlookMissedHref } from '@/lib/drilldown';

// §4 ALACAK TÜRÜ — the dashboard's view switch and the links it builds.

describe('view switch ↔ URL', () => {
  it('reads ?type=, falls back to the remembered view, then Birleşik; ignores unknown values', () => {
    expect(resolveView('TEDAVI', null)).toBe('TEDAVI');
    expect(resolveView('COMPARE', 'ORTODONTI')).toBe('COMPARE');
    expect(resolveView(null, 'ORTODONTI')).toBe('ORTODONTI');
    expect(resolveView(null, null)).toBe('ALL');
    expect(resolveView('IMPLANT', 'nonsense')).toBe('ALL');
  });

  it('writes the view into the URL, keeping the other filters; Birleşik leaves no param', () => {
    expect(withView('branchId=b1&dateFrom=2026-11-01', 'ORTODONTI')).toBe('?branchId=b1&dateFrom=2026-11-01&type=ORTODONTI');
    expect(withView('type=TEDAVI&branchId=b1', 'COMPARE')).toBe('?type=COMPARE&branchId=b1');
    expect(withView('type=TEDAVI&branchId=b1', 'ALL')).toBe('?branchId=b1');
    expect(withView('type=TEDAVI', 'ALL')).toBe('?');
  });

  it('asks the API for one type in Tedavi / Ortodonti, for both in Birleşik / Karşılaştır', () => {
    expect(viewReceivableType('TEDAVI')).toBe('TEDAVI');
    expect(viewReceivableType('ORTODONTI')).toBe('ORTODONTI');
    expect(viewReceivableType('ALL')).toBeUndefined();
    expect(viewReceivableType('COMPARE')).toBeUndefined();
  });
});

describe('remembered view (localStorage, never required)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stores and reads the last choice', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    storeView('COMPARE');
    expect(readStoredView()).toBe('COMPARE');
  });

  it('a storage that throws (private mode, blocked site data) is ignored', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('denied');
        },
        setItem: () => {
          throw new Error('denied');
        },
      },
    });
    expect(() => storeView('TEDAVI')).not.toThrow();
    expect(readStoredView()).toBeNull();
  });
});

describe('drill-down links carry the Alacak Türü', () => {
  it('files, collections and due-window links include type=… when a type is shown, and leave it out otherwise', () => {
    expect(filesHref({ health: 'OVERDUE', type: 'TEDAVI' })).toBe('/files?status=ACTIVE&health=OVERDUE&type=TEDAVI');
    expect(filesHref({ agingBucket: 'SERIOUS', type: 'ORTODONTI' })).toBe('/files?status=ACTIVE&health=OVERDUE&agingBucket=SERIOUS&type=ORTODONTI');
    expect(collectionsHref({ dateFrom: '2026-11-01', dateTo: '2026-11-30', type: 'ORTODONTI' })).toContain('type=ORTODONTI');
    expect(filesDueHref({ dueDateFrom: '2026-12-01', dueDateTo: '2026-12-31', type: 'TEDAVI' })).toContain('type=TEDAVI');
    expect(monthOutlookExpectedHref('2026-12', 'ORTODONTI')).toContain('type=ORTODONTI');
    expect(monthOutlookMissedHref('2026-11', '2026-11-15', 'TEDAVI')).toContain('type=TEDAVI');
    expect(filesHref({ health: 'OVERDUE' })).not.toContain('type=');
  });

  it('every §4 KPI card with a list opens it with the type of the view (and branch / staff / period)', () => {
    const ctx: KpiContext = { dateFrom: '2026-11-01', dateTo: '2026-11-15', today: '2026-11-15', periodWord: 'Bu Ay', branchId: 'b1', staffId: 's1' };
    const linked = KPI_DEFS.filter((d) => d.href?.(ctx, 'ORTODONTI') !== undefined);
    expect(linked.map((d) => d.key)).toEqual(
      expect.arrayContaining(['totalOutstandingBalance', 'notYetDueAmount', 'totalOverdueAmount', 'dueInPeriod', 'totalCollectedInPeriod', 'overdueCustomerCount', 'overdueFileCount']),
    );
    for (const def of linked) {
      expect(def.href?.(ctx, 'ORTODONTI'), def.key).toContain('type=ORTODONTI');
      expect(def.href?.(ctx, undefined) ?? '', def.key).not.toContain('type=');
    }
    expect(KPI_DEFS.find((d) => d.key === 'totalCollectedInPeriod')?.href?.(ctx, 'TEDAVI')).toBe(
      '/collections?cancelled=false&dateFrom=2026-11-01&dateTo=2026-11-15&branchId=b1&staffId=s1&type=TEDAVI',
    );
  });

  it('the §4 KPIs are all there, labelled for the period', () => {
    const ctx: KpiContext = { dateFrom: '2026-11-01', dateTo: '2026-11-15', today: '2026-11-15', periodWord: 'Bu Ay' };
    const labels = KPI_DEFS.map((d) => d.label(ctx));
    // §4 "Ana KPI kartları": the ten, first and in the spec's order.
    expect(labels.slice(0, 10)).toEqual([
      'Toplam Açık Alacak',
      'Toplam Gecikmiş Alacak',
      'Bugün Vadesi Gelen',
      'Bu Ay Vadesi Gelen',
      'Bu Ay Tahsil Edilen',
      'Tahsilat Oranı',
      'Hukuki Takipteki Alacak',
      'Bugünkü Ödeme Sözleri',
      'Tutulmayan Ödeme Sözleri',
      'Risk Altındaki Alacak',
    ]);
    for (const label of ['Vadesi Gelmemiş', 'Gecikmedeki Müşteri', 'Gecikmedeki Dosya', 'Bekleyen Ödeme Sözü']) expect(labels).toContain(label);
    const rate = KPI_DEFS.find((d) => d.key === 'collectionRateBps');
    expect(rate && formatKpi(rate, { collectionRateBps: 6250 } as never)).toContain('62,5');
  });
});

describe('§30 aging row → customer list', () => {
  it('carries bucket, branch and type', () => {
    expect(agingCustomersHref({ bucket: 'CRITICAL', branchId: 'b1' }, 'TEDAVI')).toBe('/customers?agingBucket=CRITICAL&branchId=b1&type=TEDAVI');
  });
  it('drops what the row does not have', () => {
    expect(agingCustomersHref({ bucket: 'NOT_DUE', branchId: null })).toBe('/customers?agingBucket=NOT_DUE');
  });
});
