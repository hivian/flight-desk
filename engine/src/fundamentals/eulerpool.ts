import { messageOf } from '../../../shared/errors.ts';
import { t } from '../../../shared/text.ts';
import type { FundamentalQuarter, Fundamentals } from '../../../shared/schemas.ts';

// Eulerpool's statements of a stock, by ISIN (https://eulerpool.com/developers): the quarters of its income statement,
// cash flow statement and balance sheet, its reporting currency, and the daily closes of its main listing in that
// currency, to price each quarter's end. Amounts and shares in millions, earnings per share in units; a period ending
// in "e" is an estimate, left out.
const BASE = 'https://api.eulerpool.com/api/1/equity';
const TIMEOUT_MS = 20_000;
const RETRY_AFTER_MS = 2_000;
// As far back as the closes go: the quarters drawn.
const CLOSES_YEARS = 10;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
// What one fetch of a stock costs the plan: its five calls.
export const REQUESTS_PER_FETCH = 5;
// A quarter's trailing twelve months: itself and the three before.
const TTM = 4;

type RawQuarter = { period: string; revenue: number | null; grossProfit?: number | null; eps: number | null; ebit: number | null; amortization: number | null; fcf: number | null; netDebt: number | null; shares: number | null };
export type Statements = { currency: string; quarters: RawQuarter[]; closes: { time: number; close: number }[] };
type FetchJson = (url: string, key: string) => Promise<unknown>;

type Row = Record<string, unknown>;
const PERIOD = /^\d{4}-\d{2}-\d{2}$/;
export const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
export const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);
const periodOf = (row: Row) => (typeof row.period === 'string' && PERIOD.test(row.period) ? row.period : null);
// A half-year's revenue is about twice its quarter's: well above one and a half times the other row of its month.
const HALF_YEAR_RATIO = 1.5;
const monthEnd = (month: string) => {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year!, m!, 0)).toISOString().slice(0, 10);
};
const monthBefore = (month: string) => {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year!, m! - 4, 1)).toISOString().slice(0, 7);
};
// A statement's dated rows by month, the months in order and each month's rows by date.
const byMonth = (statement: unknown): [string, Row[]][] => {
  const months = Map.groupBy(rows(statement).filter((row) => periodOf(row)), (row) => periodOf(row)!.slice(0, 7));
  return [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, found]) => [month, found.sort((a, b) => periodOf(a)!.localeCompare(periodOf(b)!))]);
};

// One request to Eulerpool, for the statements and the company's profile alike. It answers 503 now and then and 200 a
// moment later (ALAB, 1 Dec. 2026): a server error or a cut gets one more try after a pause, before the stock is given
// up for an hour.
export async function fetchJson(url: string, key: string, retryAfterMs = RETRY_AFTER_MS): Promise<unknown> {
  const once = () => fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  let response = await once().catch(() => null);
  if (response === null || response.status >= 500) {
    await new Promise((wait) => setTimeout(wait, retryAfterMs));
    response = await once();
  }
  if (!response.ok) throw new Error(t('Eulerpool answered {status}.', { status: response.status }));
  return response.json();
}

// A key tried before the desk keeps it: one company's profile, a request of the month's thousand.
export async function checkEulerpoolKey(key: string, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(`${BASE}/profile/US0378331005`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((failure: unknown) => {
    throw new Error(t('Eulerpool unreachable, key not checked: {error}', { error: messageOf(failure) }));
  });
  if (response.status === 401 || response.status === 403) throw new Error('Eulerpool refuses this key: check that it is copied whole.');
  if (!response.ok) throw new Error(t('Eulerpool answered {status}: key not checked, try again.', { status: response.status }));
}

export async function fetchStatements(key: string, isin: string, get: FetchJson = fetchJson): Promise<Statements> {
  const now = Date.now();
  const [income, cashflow, balance, metrics, quotes] = await Promise.all([
    get(`${BASE}/income-statement-quarterly/${isin}`, key),
    get(`${BASE}/cashflow-statement-quarterly/${isin}`, key),
    get(`${BASE}/balance-sheet-quarterly/${isin}`, key),
    get(`${BASE}/metrics/${isin}`, key),
    get(`${BASE}/quotes/${isin}?startdate=${now - CLOSES_YEARS * YEAR_MS}&enddate=${now}`, key),
  ]);
  // A quarter is known by its month: a fiscal calendar closes on a Saturday (28 June) where another statement says 30.
  const quarters = new Map<string, RawQuarter>();
  const quarter = (month: string) => {
    const known = quarters.get(month);
    if (known) return known;
    const made: RawQuarter = { period: monthEnd(month), revenue: null, grossProfit: null, eps: null, ebit: null, amortization: null, fcf: null, netDebt: null, shares: null };
    quarters.set(month, made);
    return made;
  };
  // A half-year reported beside its second quarter (STMicroelectronics: the half on 28 June, a stray row on the 30th):
  // its figures are the two quarters', so the quarter is the half less the one before it, and the stray row is left out.
  const halves = new Map<string, string>();
  const flows = (statement: unknown, fields: Record<string, string>, findHalf: boolean) => {
    for (const [month, found] of byMonth(statement)) {
      let row = found.at(-1)!;
      let half = halves.get(month) !== undefined && found.find((r) => periodOf(r) === halves.get(month));
      if (findHalf && found.length > 1) {
        const [largest, ...others] = [...found].sort((a, b) => (num(b.revenue) ?? 0) - (num(a.revenue) ?? 0));
        const next = Math.max(...others.map((r) => num(r.revenue) ?? 0));
        if (next > 0 && (num(largest!.revenue) ?? 0) >= HALF_YEAR_RATIO * next) {
          halves.set(month, periodOf(largest!)!);
          half = largest!;
        }
      }
      if (half) row = half;
      const before = half ? quarters.get(monthBefore(month)) : undefined;
      const values = Object.fromEntries(
        Object.entries(fields).map(([to, from]) => {
          const value = num(row[from]);
          if (!half) return [to, value];
          const previous = before?.[to as keyof RawQuarter];
          return [to, value !== null && typeof previous === 'number' ? value - previous : null];
        }),
      );
      Object.assign(quarter(month), values);
    }
  };
  flows(income, { revenue: 'revenue', grossProfit: 'grossIncome', eps: 'diluted_eps', ebit: 'ebit' }, true);
  flows(cashflow, { amortization: 'amortization', fcf: 'fcf' }, false);
  // The balance sheet's figures stand at a date: on a half-year's month, the half's own date.
  for (const [month, found] of byMonth(balance)) {
    const row = found.find((r) => periodOf(r) === halves.get(month)) ?? found.at(-1)!;
    Object.assign(quarter(month), { netDebt: num(row.netDebt), shares: num(row.sharesOutstanding) });
  }
  const currency = typeof (metrics as Row | null)?.currency === 'string' ? ((metrics as Row).currency as string) : '';
  const closes = rows(quotes)
    .flatMap((q) => {
      const time = num(q.timestamp);
      const close = num(q.price);
      return time !== null && close !== null ? [{ time, close }] : [];
    })
    .sort((a, b) => a.time - b.time);
  return { currency, quarters: [...quarters.values()].sort((a, b) => a.period.localeCompare(b.period)), closes };
}

const dayEnd = (period: string) => Date.parse(`${period}T23:59:59Z`);
const sum = (values: (number | null)[]) => (values.every((v) => v !== null) ? values.reduce((a, b) => a + b, 0) : null);
// A ratio only over a positive denominator: losses make no P/E nor EV/EBITDA.
const over = (numerator: number | null, denominator: number | null) => (numerator !== null && denominator !== null && denominator > 0 ? numerator / denominator : null);

// The quarters as the chart draws them: each with its trailing twelve months of earnings per share, free cash flow and
// EBITDA (EBIT plus amortisation), priced at the close of its last day, its twelve months' revenue growth and operating
// margin. Null where a figure is missing or makes no ratio.
export function quarterSeries({ currency, quarters, closes }: Statements): Fundamentals {
  const closeAt = (at: number) => {
    let found: number | null = null;
    for (const c of closes) {
      if (c.time > at) break;
      found = c.close;
    }
    return found;
  };
  const out: FundamentalQuarter[] = [];
  for (let i = TTM - 1; i < quarters.length; i++) {
    const window = quarters.slice(i - TTM + 1, i + 1);
    const q = quarters[i]!;
    const epsTtm = sum(window.map((w) => w.eps));
    const fcfTtm = sum(window.map((w) => w.fcf));
    const ebitdaTtm = sum(window.map((w) => (w.ebit !== null && w.amortization !== null ? w.ebit + w.amortization : null)));
    const close = closeAt(dayEnd(q.period));
    const marketCap = close !== null && q.shares !== null ? close * q.shares : null;
    // The twelve months' revenue against the twelve months a year before: eight quarters reported.
    const revenueTtm = sum(window.map((w) => w.revenue));
    const ebitTtm = sum(window.map((w) => w.ebit));
    const yearBefore = i - TTM >= TTM - 1 ? sum(quarters.slice(i - 2 * TTM + 1, i - TTM + 1).map((w) => w.revenue)) : null;
    const growth = (before: number | null | undefined) => (q.revenue !== null && before ? (q.revenue / before - 1) * 100 : null);
    const revenueGrowthPct = revenueTtm !== null && yearBefore !== null && yearBefore > 0 ? (revenueTtm / yearBefore - 1) * 100 : null;
    const fcfMarginPct = fcfTtm !== null && revenueTtm !== null && revenueTtm > 0 ? (fcfTtm / revenueTtm) * 100 : null;
    out.push({
      period: q.period,
      epsTtm,
      pe: over(close, epsTtm),
      fcfYieldPct: fcfTtm !== null && marketCap !== null && marketCap > 0 ? (fcfTtm / marketCap) * 100 : null,
      evEbitda: marketCap !== null && q.netDebt !== null ? over(marketCap + q.netDebt, ebitdaTtm) : null,
      revenueGrowthPct,
      operatingMarginPct: ebitTtm !== null && revenueTtm !== null && revenueTtm > 0 ? (ebitTtm / revenueTtm) * 100 : null,
      quarterGrowthPct: growth(quarters[i - TTM]?.revenue),
      // A gross profit of nil is a statement without the line (a bank), not a margin of nothing; a copy kept from before
      // the line was read has none either.
      grossMarginPct: q.grossProfit && q.revenue !== null && q.revenue > 0 ? (q.grossProfit / q.revenue) * 100 : null,
      fcfMarginPct,
      ruleOf40: revenueGrowthPct !== null && fcfMarginPct !== null ? revenueGrowthPct + fcfMarginPct : null,
      sequentialGrowthPct: growth(quarters[i - 1]?.revenue),
      revenueTtm,
      ps: over(marketCap, revenueTtm),
      fcfTtm,
      ebitdaTtm,
      shares: q.shares,
      netDebt: q.netDebt,
    });
  }
  return { currency, quarters: out, closes };
}
