import { afterEach, describe, expect, it, vi } from 'vitest';
import { awaitsOutcome, companyEvents, COMPANY_REQUESTS, fetchCompany} from './company.ts';
import { daysUntil } from '../../../shared/time.ts';

const answers: Record<string, unknown> = {
  'equity/profile': { name: 'Airbus SE', sector: 'Industrials', industry: 'Aerospace & Defense', country: 'NL', employees: 126500, website: 'http://www.airbus.com/' },
  'equity-extended/earnings-calendar': [
    { date: '2027-02-18', epsActual: null, epsEstimate: 3.01 },
    { date: '2025-10-29', epsActual: 1.41, epsEstimate: 1.2 },
    { date: '2026-02-19', epsActual: 2.9, epsEstimate: 3.1 },
    { date: 'soon', epsActual: null, epsEstimate: null },
  ],
  'equity/dividends': [
    { payDate: '2026-04-23', period: '2026-04-21', dividend: 3.2 },
    { payDate: '2000-06-06', period: '2000-06-06', dividend: 0 },
  ],
  'equity/splits': [{ date: '2020-08-31', fromFactor: 1, toFactor: 4 }],
};
const get = vi.fn(async (url: string) => answers[Object.keys(answers).find((k) => url.includes(`/${k}/`))!]);

describe('company', () => {
  it('reads the profile and the dated events from the four answers', async () => {
    const company = await fetchCompany('k', 'NL0000235190', get, '2026-11-13');
    expect(get).toHaveBeenCalledTimes(COMPANY_REQUESTS);
    expect(company).toMatchObject({ name: 'Airbus SE', sector: 'Industrials', industry: 'Aerospace & Defense', country: 'NL', employees: 126500 });
    // Dated, sorted, the undated one left out; a dividend of nothing too.
    expect(company.earnings.map((r) => r.date)).toEqual(['2025-10-29', '2026-02-19', '2027-02-18']);
    expect(company.dividends).toEqual([{ exDate: '2026-04-21', payDate: '2026-04-23', amount: 3.2 }]);
    expect(company.splits).toEqual([{ date: '2020-08-31', ratio: '4:1' }]);
  });

  it('names the next report and the next ex-dividend from a day on', async () => {
    const company = await fetchCompany('k', 'NL0000235190', get, '2026-11-13');
    expect(companyEvents(company, '2026-11-13')).toEqual({ nextEarnings: '2027-02-18', nextExDividend: null, lastReport: { date: '2026-02-19', epsActual: 2.9, epsEstimate: 3.1 } });
    // The day of a report whose outcome is published, the one after is the next.
    expect(companyEvents(company, '2026-02-19')).toEqual({ nextEarnings: '2027-02-18', nextExDividend: { date: '2026-04-21', amount: 3.2 }, lastReport: { date: '2026-02-19', epsActual: 2.9, epsEstimate: 3.1 } });
    expect(daysUntil('2026-11-15', '2026-11-13')).toBe(2);
    // A copy from before a report due today awaits its outcome; one fetched the day after does not.
    const pending = { ...company, earnings: [{ date: '2026-11-13', epsActual: null, epsEstimate: 3 }] };
    expect(awaitsOutcome(pending, Date.parse('2026-11-12'), '2026-11-13')).toBe(true);
    expect(awaitsOutcome(pending, Date.parse('2026-11-14T12:00:00Z'), '2026-11-14')).toBe(false);
    expect(awaitsOutcome(pending, Date.parse('2026-11-12'), '2026-11-20')).toBe(false);
    expect(awaitsOutcome(company, Date.parse('2026-11-12'), '2026-11-13')).toBe(false);
  });
});

describe('company over the network', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks Eulerpool with the key, sorts the dividends by ex-date, and says when Eulerpool refuses', async () => {
    const asked: { url: string; auth: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        asked.push({ url, auth: new Headers(init.headers).get('authorization') });
        const body = url.includes('/dividends/')
          ? [
              { period: '2026-04-21', payDate: '2026-04-23', dividend: 3.2 },
              { period: '2025-04-15', payDate: '2025-04-17', dividend: 2 },
            ]
          : url.includes('/profile/')
            ? { name: 'Airbus SE' }
            : [];
        return new Response(JSON.stringify(body));
      }),
    );
    const company = await fetchCompany('the-key', 'NL0000235190', undefined, '2026-11-13');
    expect(asked).toHaveLength(COMPANY_REQUESTS);
    expect(asked.every((a) => a.auth === 'Bearer the-key' && a.url.includes('NL0000235190'))).toBe(true);
    expect(company.dividends.map((d) => d.exDate)).toEqual(['2025-04-15', '2026-04-21']);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 429 })));
    await expect(fetchCompany('the-key', 'NL0000235190')).rejects.toThrow('Eulerpool a répondu 429.');
  });
});
