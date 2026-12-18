import { describe, expect, it, vi } from 'vitest';
import { fetchStatements, quarterSeries, REQUESTS_PER_FETCH, type Statements } from './eulerpool.ts';

const periods = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
// Each quarter: EPS 1, free cash flow 100, EBIT 150 and amortisation 50 (EBITDA 200), net debt 1 000, 100 shares;
// the close is 50 at every quarter's end.
const statements: Statements = {
  currency: 'EUR',
  quarters: periods.map((period) => ({ period, revenue: 1000, eps: 1, ebit: 150, amortization: 50, fcf: 100, netDebt: 1000, shares: 100 })),
  closes: periods.map((period) => ({ time: Date.parse(`${period}T16:00:00Z`), close: 50 })),
};

describe('fundamentals', () => {
  it('sums the trailing twelve months and prices each quarter at its last close', () => {
    const { quarters } = quarterSeries(statements);
    expect(quarters.map((q) => q.period)).toEqual(['2025-12-31', '2026-03-31']);
    const [first] = quarters;
    expect(first!.epsTtm).toBe(4);
    // 50 / 4
    expect(first!.pe).toBe(12.5);
    // 400 of free cash flow on a market cap of 5 000
    expect(first!.fcfYieldPct).toBe(8);
    // (5 000 + 1 000) / 800
    expect(first!.evEbitda).toBe(7.5);
    // What prices any day: the twelve months' figures, the shares and the net debt, and the daily closes.
    expect(first).toMatchObject({ fcfTtm: 400, ebitdaTtm: 800, shares: 100, netDebt: 1000 });
    expect(quarterSeries(statements).closes).toHaveLength(5);
  });

  it("grows the twelve months' revenue on the year before, once eight quarters are reported", () => {
    const eight = ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', ...periods.slice(0, 4)];
    const growing: Statements = { ...statements, quarters: eight.map((period, i) => ({ period, revenue: i < 4 ? 1000 : 1100, eps: 1, ebit: 150, amortization: 50, fcf: 100, netDebt: 1000, shares: 100 })) };
    const { quarters } = quarterSeries(growing);
    // The fourth quarter has no year before it; the eighth sets 4 400 against 4 000.
    expect(quarters[0]!.revenueGrowthPct).toBeNull();
    expect(quarters.at(-1)!.revenueGrowthPct).toBeCloseTo(10);
    // 600 of EBIT on 4 400 of revenue.
    expect(quarters.at(-1)!.operatingMarginPct).toBeCloseTo((600 / 4400) * 100);
  });

  it('grows each quarter on the same one a year before and on the one before it, and prices the twelve months of sales', () => {
    // Revenue 1 000, 1 000, 1 000, 1 000, then 1 200 and 1 500: the growth speeds up.
    const growing: Statements = { ...statements, quarters: [...statements.quarters.slice(0, 4), { ...statements.quarters[4]!, revenue: 1200 }, { ...statements.quarters[4]!, period: '2026-06-30', revenue: 1500 }] };
    const { quarters } = quarterSeries(growing);
    expect(quarters[0]).toMatchObject({ quarterGrowthPct: null, sequentialGrowthPct: 0, revenueTtm: 4000 });
    expect(quarters[1]!.quarterGrowthPct).toBeCloseTo(20);
    expect(quarters[1]!.sequentialGrowthPct).toBeCloseTo(20);
    expect(quarters[2]!.quarterGrowthPct).toBeCloseTo(50);
    expect(quarters[2]!.sequentialGrowthPct).toBeCloseTo(25);
    // A market cap of 5 000 on 4 000 of sales.
    expect(quarters[0]!.ps).toBe(1.25);
  });

  it('gives the quarter its gross margin, the twelve months their free cash flow margin, and the rule of 40', () => {
    const eight = ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', ...periods.slice(0, 4)];
    const growing: Statements = {
      ...statements,
      quarters: eight.map((period, i) => ({ period, revenue: i < 4 ? 1000 : 1100, grossProfit: i === 7 ? 770 : 700, eps: 1, ebit: 150, amortization: 50, fcf: 110, netDebt: 1000, shares: 100 })),
    };
    const last = quarterSeries(growing).quarters.at(-1)!;
    expect(last.grossMarginPct).toBeCloseTo(70);
    // 440 of free cash flow on 4 400 of sales: 10 %, on a growth of 10 %.
    expect(last.fcfMarginPct).toBeCloseTo(10);
    expect(last.ruleOf40).toBeCloseTo(20);
    // A copy kept from before the gross profit was read, and a bank's nil line: no margin.
    expect(quarterSeries(statements).quarters[0]!.grossMarginPct).toBeNull();
    const bank: Statements = { ...statements, quarters: statements.quarters.map((q) => ({ ...q, grossProfit: 0 })) };
    expect(quarterSeries(bank).quarters[0]!.grossMarginPct).toBeNull();
  });

  it('makes no ratio of a loss or of a missing figure', () => {
    const lossy: Statements = { ...statements, quarters: statements.quarters.map((q, i) => (i === 2 ? { ...q, eps: -5, fcf: null } : q)) };
    const [first] = quarterSeries(lossy).quarters;
    expect(first!.epsTtm).toBe(-2);
    expect(first!.pe).toBeNull();
    expect(first!.fcfYieldPct).toBeNull();
    expect(first!.evEbitda).toBe(7.5);
  });

  it('reads the statements from the five answers, estimates left out', async () => {
    const answers: Record<string, unknown> = {
      'income-statement-quarterly': [
        { period: '2025-09-30', revenue: 17826, grossIncome: 8540, diluted_eps: 1.41, ebit: 1639 },
        { period: '2026-12-31e', diluted_eps: 2, ebit: 2000 },
      ],
      'cashflow-statement-quarterly': [{ period: '2025-09-30', amortization: 653, fcf: 707 }],
      'balance-sheet-quarterly': [{ period: '2025-09-30', netDebt: 5177, sharesOutstanding: 789.4 }],
      metrics: { currency: 'EUR' },
      quotes: [{ timestamp: 1_700_000_000_000, price: 150 }],
    };
    const get = vi.fn(async (url: string) => answers[Object.keys(answers).find((k) => url.includes(`/${k}/`))!]);
    const read = await fetchStatements('k', 'NL0000235190', get);
    expect(get).toHaveBeenCalledTimes(REQUESTS_PER_FETCH);
    expect(read.currency).toBe('EUR');
    expect(read.quarters).toEqual([{ period: '2025-09-30', revenue: 17826, grossProfit: 8540, eps: 1.41, ebit: 1639, amortization: 653, fcf: 707, netDebt: 5177, shares: 789.4 }]);
    expect(read.closes).toEqual([{ time: 1_700_000_000_000, close: 150 }]);
  });

  it('takes a quarter by its month, and turns a half-year reported beside a stray row back into its second quarter', async () => {
    // STMicroelectronics as Eulerpool has it: the half on 29 June (3 465 + 3 232), a stray row on the 30th; the cash
    // flow on the 30th alone, a fiscal Saturday elsewhere.
    const answers: Record<string, unknown> = {
      'income-statement-quarterly': [
        { period: '2024-03-31', revenue: 3465, diluted_eps: 0.55, ebit: 551 },
        { period: '2024-06-29', revenue: 6697, diluted_eps: 0.92, ebit: 1043 },
        { period: '2024-06-30', revenue: 3615, diluted_eps: 0.42, ebit: 419 },
        { period: '2024-09-28', revenue: 3251, diluted_eps: 0.38, ebit: 381 },
      ],
      'cashflow-statement-quarterly': [
        { period: '2024-03-31', amortization: 430, fcf: -135 },
        { period: '2024-06-30', amortization: 489, fcf: 13 },
        { period: '2024-09-30', amortization: 440, fcf: 54 },
      ],
      'balance-sheet-quarterly': [
        { period: '2024-06-29', netDebt: -3312, sharesOutstanding: 903 },
        { period: '2024-06-30', netDebt: 258, sharesOutstanding: 941 },
      ],
      metrics: { currency: 'USD' },
      quotes: [],
    };
    const get = vi.fn(async (url: string) => answers[Object.keys(answers).find((k) => url.includes(`/${k}/`))!]);
    const { quarters } = await fetchStatements('k', 'NL0000226223', get);
    expect(quarters.map((q) => q.period)).toEqual(['2024-03-31', '2024-06-30', '2024-09-30']);
    expect(quarters[1]).toMatchObject({ revenue: 3232, ebit: 492, amortization: 489, fcf: 13, netDebt: -3312, shares: 903 });
    expect(quarters[1]!.eps).toBeCloseTo(0.37);
    // The 28 September of the income statement and the 30 of the cash flow make one quarter.
    expect(quarters[2]).toMatchObject({ revenue: 3251, fcf: 54 });
  });
});
