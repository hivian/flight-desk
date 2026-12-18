import type { Company, CompanyDividend, CompanyEarnings, CompanySplit } from '../../../shared/schemas.ts';
import { DAY_MS, daysUntil } from '../../../shared/time.ts';
import { createIsinCache } from './isin-cache.ts';
import { fetchJson, num, rows } from './eulerpool.ts';

// Eulerpool's profile of a company and its dated events, by ISIN: its sector and industry, its earnings reports past
// (the estimate and the outcome) and announced, its dividends by ex-date, its splits. Four calls.
const BASE = 'https://api.eulerpool.com/api/1';
export const COMPANY_REQUESTS = 4;
// How many past earnings and dividends the desk keeps: two years of either.
const PAST_EARNINGS = 8;
const PAST_DIVIDENDS = 8;

type Row = Record<string, unknown>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const date = (value: unknown): string | null => (typeof value === 'string' && DATE.test(value) ? value : null);
const byDate = <T extends { date: string }>(a: T, b: T) => a.date.localeCompare(b.date);

// The past kept to the last few, the future whole: the chart marks what it shows, the bar and the monitor name what comes.
const recentAndComing = <T>(list: T[], dateOf: (item: T) => string, today: string, past: number): T[] => {
  const gone = list.filter((item) => dateOf(item) < today);
  return [...gone.slice(-past), ...list.filter((item) => dateOf(item) >= today)];
};

export async function fetchCompany(key: string, isin: string, get = fetchJson, today = new Date().toISOString().slice(0, 10)): Promise<Company> {
  const [profile, earnings, dividends, splits] = await Promise.all([
    get(`${BASE}/equity/profile/${isin}`, key),
    get(`${BASE}/equity-extended/earnings-calendar/${isin}`, key),
    get(`${BASE}/equity/dividends/${isin}`, key),
    get(`${BASE}/equity/splits/${isin}`, key),
  ]);
  const p = (profile ?? {}) as Row;
  const reports = rows(earnings)
    .flatMap((row): CompanyEarnings[] => {
      const when = date(row.date);
      return when ? [{ date: when, epsActual: num(row.epsActual), epsEstimate: num(row.epsEstimate) }] : [];
    })
    .sort(byDate);
  const paid = rows(dividends)
    .flatMap((row): CompanyDividend[] => {
      const exDate = date(row.period);
      const amount = num(row.dividend);
      return exDate && amount !== null && amount > 0 ? [{ exDate, payDate: date(row.payDate), amount }] : [];
    })
    .sort((a, b) => a.exDate.localeCompare(b.exDate));
  const split = rows(splits)
    .flatMap((row): CompanySplit[] => {
      const when = date(row.date);
      const from = num(row.fromFactor);
      const to = num(row.toFactor);
      return when && from && to ? [{ date: when, ratio: `${to}:${from}` }] : [];
    })
    .sort(byDate);
  return {
    name: text(p.name) ?? '',
    sector: text(p.sector),
    industry: text(p.industry),
    country: text(p.country),
    employees: num(p.employees),
    website: text(p.website),
    earnings: recentAndComing(reports, (r) => r.date, today, PAST_EARNINGS),
    dividends: recentAndComing(paid, (d) => d.exDate, today, PAST_DIVIDENDS),
    splits: split,
  };
}

// What the monitor watches: the next earnings report and the next ex-dividend date, from today on, and the last report
// once published (its outcome against the estimate).
export type CompanyEvents = {
  nextEarnings: string | null;
  nextExDividend: { date: string; amount: number } | null;
  lastReport: CompanyEarnings | null;
};
export function companyEvents(company: Company, today: string): CompanyEvents {
  const nextEarnings = company.earnings.find((r) => r.date >= today && r.epsActual === null)?.date ?? null;
  const dividend = company.dividends.find((d) => d.exDate >= today);
  const lastReport = company.earnings.filter((r) => r.date <= today && r.epsActual !== null).at(-1) ?? null;
  return { nextEarnings, nextExDividend: dividend ? { date: dividend.exDate, amount: dividend.amount } : null, lastReport };
}

// Whether a copy of the company predates the outcome of a report due by today: the day of a report, the copy kept is
// asked again for the figures published.
export function awaitsOutcome(company: Company, fetchedAt: number, today: string): boolean {
  const due = company.earnings.find((r) => r.date <= today && r.epsActual === null && daysUntil(today, r.date) <= 1);
  return due !== undefined && fetchedAt < Date.parse(due.date) + DAY_MS;
}

// A company's events kept a week in data/fundamentals/<ISIN>.company.json.
export function createCompanyStore(dir: string, key: string | null | (() => string | null), { fetch = fetchCompany, now }: { fetch?: typeof fetchCompany; now?: () => number } = {}) {
  return createIsinCache<Company>(dir, key, { suffix: '.company', fetch: (k, isin) => fetch(k, isin), cost: COMPANY_REQUESTS, now });
}
export type CompanyStore = ReturnType<typeof createCompanyStore>;
