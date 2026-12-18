import { describe, expect, it } from 'vitest';
import { earningsSurprise, surprisePct } from './earnings.ts';
import type { Company } from './schemas.ts';

const company = (earnings: Company['earnings']): Company => ({ name: 'X', sector: null, industry: null, country: null, employees: null, website: null, earnings, dividends: [], splits: [] });

describe('earnings surprise', () => {
  it('measures the EPS against the estimate, on the estimate’s size whatever its sign', () => {
    expect(surprisePct({ date: '2026-10-29', epsActual: 1.5, epsEstimate: 1.2 })).toBeCloseTo(25);
    expect(surprisePct({ date: '2026-10-29', epsActual: -0.5, epsEstimate: -1 })).toBeCloseTo(50);
    expect(surprisePct({ date: '2026-10-29', epsActual: 1, epsEstimate: 0 })).toBeNull();
    expect(surprisePct({ date: '2026-10-29', epsActual: null, epsEstimate: 1 })).toBeNull();
  });

  it('gives the last report published while its drift may run, none past ninety days or before any outcome', () => {
    const earnings = [
      { date: '2026-07-30', epsActual: 1, epsEstimate: 1.1 },
      { date: '2026-10-29', epsActual: 1.5, epsEstimate: 1.2 },
      { date: '2027-01-28', epsActual: null, epsEstimate: 1.6 },
    ];
    expect(earningsSurprise(company(earnings), '2026-11-10')).toMatchObject({ date: '2026-10-29', actual: 1.5, estimate: 1.2, daysSince: 12 });
    expect(earningsSurprise(company(earnings), '2027-01-27')?.daysSince).toBe(90);
    expect(earningsSurprise(company(earnings), '2027-01-28')).toBeNull();
    expect(earningsSurprise(company(earnings.slice(2)), '2026-11-10')).toBeNull();
    expect(earningsSurprise(null, '2026-11-10')).toBeNull();
  });
});
