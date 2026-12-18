import { describe, expect, it } from 'vitest';
import { impliedMovePct, ivStats, movingAverage, nextReportDate, relativeStrength, returnPct, sectorEtf, shortableLevel } from './market-context.ts';
import type { Company } from './schemas.ts';

describe('the market context', () => {
  it('measures returns, relative strength and moving averages over the last sessions', () => {
    const closes = Array.from({ length: 130 }, (_, i) => 100 + i);
    expect(returnPct(closes, 20)).toBeCloseTo((229 / 209 - 1) * 100);
    expect(returnPct([1, 2], 5)).toBeNull();
    const index = Array.from({ length: 130 }, (_, i) => 1000 + i * 5);
    const rs = relativeStrength(closes, index, 'SPX');
    expect(rs.map((r) => r.sessions)).toEqual([20, 60, 120]);
    expect(rs[0]!.differencePct).toBeCloseTo(rs[0]!.stockPct - rs[0]!.benchmarkPct);
    expect(relativeStrength([1, 2, 3], index, 'SPX')).toEqual([]);
    expect(movingAverage([1, 2, 3, 4], 2)).toBe(3.5);
    expect(movingAverage([1], 2)).toBeNull();
  });

  it('places the implied volatility in its year, reads the shortable tick and the straddle', () => {
    const iv = ivStats([0.2, 0.4, 0.3, 0.25]);
    expect(iv).toEqual({ currentPct: 25, rankPct: 25, percentilePct: 25, lowPct: 20, highPct: 40, days: 4 });
    expect(ivStats([0.3333, 0.1])).toMatchObject({ currentPct: 10, lowPct: 10, highPct: 33.3 });
    expect(ivStats([0, Number.NaN])).toBeNull();
    expect(ivStats([0.3])).toMatchObject({ rankPct: 50, percentilePct: 0 });
    expect([3, 2, 1].map(shortableLevel)).toEqual(['easy', 'available', 'hard']);
    expect(impliedMovePct(8, 100)).toBe(8);
  });

  it('finds the next report date on or after today', () => {
    const company = { earnings: [{ date: '2026-08-01' }, { date: '2026-12-10' }, { date: '2026-11-25' }] } as Company;
    expect(nextReportDate(company, '2026-11-22')).toBe('2026-11-25');
    expect(nextReportDate(company, '2026-12-11')).toBeNull();
    expect(nextReportDate(null, '2026-11-22')).toBeNull();
  });
});

describe('sector ETF', () => {
  it('reads a stock against its industry’s ETF, else its sector’s, in dollars only', () => {
    expect(sectorEtf({ sector: 'Information Technology', industry: 'Semiconductors & Semiconductor Equipment' }, 'USD')).toBe('SMH');
    expect(sectorEtf({ sector: 'Information Technology', industry: 'IT Services' }, 'USD')).toBe('XLK');
    expect(sectorEtf({ sector: 'Industrials', industry: 'Aerospace & Defense' }, 'EUR')).toBeNull();
    expect(sectorEtf({ sector: 'N/A', industry: 'N/A' }, 'USD')).toBeNull();
    expect(sectorEtf(null, 'USD')).toBeNull();
  });
});
