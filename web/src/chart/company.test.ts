import { describe, expect, it } from 'vitest';
import type { Company } from '../../../shared/schemas.ts';
import { nextEarnings } from './company.ts';

const company: Company = {
  name: 'Airbus SE',
  sector: 'Industrials',
  industry: 'Aerospace & Defense',
  country: 'NL',
  employees: null,
  website: null,
  earnings: [{ date: '2025-10-29', epsActual: 1.41, epsEstimate: 1.2 }, { date: '2026-02-18', epsActual: null, epsEstimate: 3 }],
  dividends: [],
  splits: [],
};

describe('next earnings', () => {
  it('says how far the next report is', () => {
    expect(nextEarnings(company, '2026-02-18')?.text).toBe('aujourd’hui');
    expect(nextEarnings(company, '2026-02-17')?.text).toBe('demain');
    expect(nextEarnings(company, '2026-02-10')?.text).toBe('dans 8 jours');
    expect(nextEarnings(company, '2025-12-01')?.text).toBe('le 18 févr.');
    expect(nextEarnings(company, '2026-03-01')).toBeNull();
    expect(nextEarnings(null, '2026-03-01')).toBeNull();
  });
});
