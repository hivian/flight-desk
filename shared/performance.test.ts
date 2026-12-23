import { describe, expect, it } from 'vitest';
import type { TradeSummary } from './schemas.ts';
import { accountStats, bySymbol, closedTrades, performanceOf, sharpe, splitWindow, statsOf, versusBenchmark, yearlyReturns } from './performance.ts';

const DAY = 86_400_000;
const MONDAY = Date.UTC(2026, 10, 2, 15);
// Opened at MONDAY and closed `day` days later: a trade's holding time is its day count.
const trade = (id: string, day: number, pnl: number | null, r: number | null = null, symbol = 'TTE', tags: Partial<Pick<TradeSummary, 'setup' | 'mistakes'>> = {}) =>
  ({ id, symbol, openedAt: MONDAY, closedAt: pnl === null ? null : MONDAY + day * DAY, pnl, r, commissions: pnl === null ? 0 : 2, setup: null, mistakes: [], ...tags }) as TradeSummary;

describe('statsOf', () => {
  const trades = closedTrades([
    trade('a', 0, 100, 1),
    trade('b', 1, -50, -0.5),
    trade('c', 2, 200, 2),
    trade('d', 3, 30),
    trade('e', 4, -80, -1),
    trade('f', 7, -20, -0.2),
    trade('open', 8, null),
  ]);
  const stats = statsOf(trades);

  it('counts wins and losses on the net result, and leaves out the open trades', () => {
    expect(stats).toMatchObject({ trades: 6, wins: 3, losses: 3, winRate: 0.5, pnl: 180, avgWin: 110, commissions: 12 });
    expect(stats.avgLoss).toBeCloseTo(-50);
    expect(stats.profitFactor).toBeCloseTo(330 / 150);
  });

  it('takes R from the trades that have one only', () => {
    expect(stats.withR).toBe(5);
    expect(stats.totalR).toBeCloseTo(1.3);
    expect(stats.expectancyR).toBeCloseTo(0.26);
  });

  it('measures the deepest fall from a peak, the best run of wins and the current streak', () => {
    // Peak 280 after d, down to 180 after f.
    expect(stats.maxDrawdown).toBe(100);
    expect(stats.bestStreak).toBe(2);
    expect(stats.streak).toBe(-2);
    expect(stats.curve.map((p) => p.pnl)).toEqual([100, 50, 250, 280, 200, 180]);
  });

  it('tells how long the winners and the losers were held', () => {
    // Winners closed after 0, 2 and 3 days; losers after 1, 4 and 7.
    expect(stats.holdWin).toBeCloseTo((5 / 3) * DAY);
    expect(stats.holdLoss).toBeCloseTo(4 * DAY);
  });

  it('has nothing to divide by without a loss or an R', () => {
    expect(statsOf(closedTrades([trade('a', 0, 10)]))).toMatchObject({ profitFactor: null, totalR: null, expectancyR: null, streak: 1 });
  });
});

describe('splitWindow', () => {
  it('compares the window with the same span just before it', () => {
    const trades = closedTrades([trade('old', -20, 1), trade('before', -10, 1), trade('in', -2, 1)]);
    const { current, previous } = splitWindow(trades, 7, MONDAY);
    expect(current.map((t) => t.id)).toEqual(['in']);
    expect(previous.map((t) => t.id)).toEqual(['before']);
  });
});

describe('sharpe', () => {
  it('counts the flat weekdays between trades and skips the weekend', () => {
    const steady = closedTrades([0, 1, 2, 3, 4, 7].map((day, i) => trade(String(i), day, i % 2 ? 50 : 100)));
    // Six sessions Monday to Monday: returns of 1 % and 0.5 % in turn, mean 0.75 %, each 0.25 % from it.
    expect(sharpe(steady, 10_000)).toBeCloseTo((0.0075 / Math.sqrt((6 * 0.0025 ** 2) / 5)) * Math.sqrt(252), 5);
    // A flat Wednesday between two trades counts as a session at 0.
    const gap = closedTrades([0, 1, 3, 4, 7].map((day, i) => trade(String(i), day, 100)));
    expect(sharpe([...gap, ...closedTrades([trade('x', 8, 100)])], 10_000)).toBeCloseTo((0.01 * 6 / 7 / Math.sqrt((6 * (0.01 / 7) ** 2 + (0.06 / 7) ** 2) / 6)) * Math.sqrt(252), 5);
    expect(sharpe(steady.slice(0, 4), 10_000)).toBeNull();
  });
});

describe('bySymbol', () => {
  it('ranks the symbols by what they returned', () => {
    const trades = closedTrades([trade('a', 0, 10, null, 'AIR'), trade('b', 1, 50, null, 'TTE'), trade('c', 2, 15, null, 'AIR')]);
    expect(bySymbol(trades)).toEqual([
      { symbol: 'TTE', pnl: 50, trades: 1 },
      { symbol: 'AIR', pnl: 25, trades: 2 },
    ]);
  });
});

describe('accountStats', () => {
  const days = [
    { day: '2026-11-02', nav: 10_000, flows: 0, other: 0 },
    { day: '2026-11-03', nav: 11_000, flows: 0, other: 0 },
    // A deposit of 1 000 that day: the account itself lost 1 000, a tenth of what it held.
    { day: '2026-11-04', nav: 11_000, flows: 1_000, other: 0 },
    { day: '2026-11-05', nav: 12_100, flows: 0, other: 0 },
  ];

  it('leaves the deposits out of the return, and measures the fall from the peak', () => {
    const stats = accountStats(days, null)!;
    // 1.1 × (10 000 / 11 000) × 1.1
    expect(stats.twr).toBeCloseTo(1.1 * (10_000 / 11_000) * 1.1 - 1);
    expect(stats.maxDrawdown).toBeCloseTo(1 - 10_000 / 11_000);
    expect(stats).toMatchObject({ start: 10_000, end: 12_100, flows: 1_000, sharpe: null });
  });

  it('starts at the window, and needs two days', () => {
    expect(accountStats(days, '2026-11-04')).toMatchObject({ start: 11_000, flows: 0 });
    expect(accountStats(days, '2026-11-05')).toBeNull();
  });

  it('starts empty over a history that opens at 0, the first deposit counted, the return the same', () => {
    const opened = [{ day: '2026-10-30', nav: 0, flows: 0, other: 0 }, { ...days[0]!, flows: 10_000 }, ...days.slice(1)];
    expect(accountStats(opened, null)).toMatchObject({ start: 0, flows: 11_000, end: 12_100, twr: accountStats(days, null)!.twr });
    expect(accountStats(opened, '2026-11-02')).toMatchObject({ start: 10_000, flows: 1_000 });
  });
});

describe('yearlyReturns', () => {
  // 100 at the start of 2025; 105 by mid-year, when 100 more come in; 210 at its end; 231 in March 2026.
  const history = [
    { day: '2025-01-01', nav: 100, flows: 0, other: 0 },
    { day: '2025-07-02', nav: 205, flows: 100, other: 0 },
    { day: '2025-12-31', nav: 210, flows: 0, other: 0 },
    { day: '2026-03-02', nav: 231, flows: 0, other: 0 },
  ];

  it('sets the gain against the capital put in, chains the days for the TWR, and weighs the money for the IRR', () => {
    const [first, second] = yearlyReturns(history);
    expect(first).toMatchObject({ year: 2025, from: '2025-01-01', to: '2025-12-31', start: 100, end: 210, flows: 100, deposits: 100, withdrawals: 0, gain: 10 });
    expect(first!.simple).toBeCloseTo(10 / 200);
    expect(first!.twr).toBeCloseTo((205 - 100) / 100 * (210 / 205) - 1);
    // -100 g - 100 g^0.5 + 210 = 0: the deposit came halfway.
    expect(first!.irr).toBeCloseTo(((-100 + Math.sqrt(100 ** 2 + 4 * 100 * 210)) / 200) ** 2 - 1, 6);
    // A year starts from the last close of the one before; without flows the three agree.
    expect(second).toMatchObject({ year: 2026, from: '2025-12-31', to: '2026-03-02', start: 210, end: 231, flows: 0, gain: 21 });
    for (const rate of [second!.simple, second!.twr, second!.irr]) expect(rate).toBeCloseTo(0.1, 6);
  });

  it('starts the opening year at 0 with the first deposit counted, the returns running from the first day with money', () => {
    const opened = [{ day: '2024-11-05', nav: 0, flows: 0, other: 0 }, { day: '2024-12-31', nav: 0, flows: 0, other: 0 }, { day: '2025-03-03', nav: 1_000, flows: 1_000, other: 0 }, ...history.slice(1)];
    const [first] = yearlyReturns(opened);
    // From the last day at 0: 1 000 deposited, 100 more in July, 210 at the end; the gain is what the deposits did not bring.
    expect(first).toMatchObject({ year: 2025, from: '2024-12-31', start: 0, deposits: 1_100, withdrawals: 0, end: 210, gain: 210 - 1_100 });
    expect(first!.simple).toBeCloseTo((210 - 1_100) / 1_100);
    expect(Number.isFinite(first!.twr)).toBe(true);
    expect(accountStats(opened, null)).toMatchObject({ start: 0, flows: 1_100 });
  });

  it('tells the part of the gain that is not the trades: interest, dividends, fees', () => {
    const withOther = history.map((d, i) => (i === 1 ? { ...d, other: -30 } : d));
    const [first] = yearlyReturns(withOther);
    // The gain is the account's whatever moved it; the trades made 10 + 30 of it, the interest took 30.
    expect(first).toMatchObject({ gain: 10, other: -30 });
    expect(accountStats(withOther, null)).toMatchObject({ other: -30 });
  });

  it('skips a year of a single close', () => {
    expect(yearlyReturns([{ day: '2025-12-31', nav: 100, flows: 0, other: 0 }])).toEqual([]);
  });
});

describe('performanceOf', () => {
  const trades = [trade('a', 0, 100, 1, 'AIR'), trade('b', 1, -50, null), trade('c', 2, 80, 1, 'AIR')];
  const at = (overrides: { capital?: number | null; symbol?: string }) =>
    performanceOf(trades, null, { window: 'all', symbol: '', capital: 10_000, now: MONDAY + 10 * DAY, ...overrides });

  it('filters by stock, keeps the list of stocks, and says why there is no Sharpe ratio', () => {
    expect(at({ symbol: 'AIR' }).stats.trades).toBe(2);
    expect(at({ symbol: 'AIR' }).symbols).toEqual(['AIR', 'TTE']);
    expect(at({}).ratio).toEqual({ missing: 'days' });
    expect(at({ capital: null }).ratio).toEqual({ missing: 'capital' });
  });

  it('counts each setup and each mistake over the period, the most traded first, the untagged trades in none', () => {
    const tagged = [
      trade('a', 0, 100, 1, 'AIR', { setup: 'breakout' }),
      trade('b', 1, -50, -0.5, 'AIR', { setup: 'breakout', mistakes: ['moved-stop', 'fomo'] }),
      trade('c', 2, 80, 2, 'TTE', { setup: 'breakout' }),
      // A retired setup is an id as any other: its trades still count under it.
      trade('d', 3, -40, -1, 'TTE', { setup: 'gap', mistakes: ['moved-stop'] }),
      trade('e', 4, 20, null, 'TTE', { mistakes: ['fomo'] }),
      trade('open', 5, null, null, 'TTE', { setup: 'gap' }),
      // Before the 7 days: out of the period.
      trade('old', -10, 500, 5, 'TTE', { setup: 'gap' }),
    ];
    const { setups, mistakes } = performanceOf(tagged, null, { window: '7', symbol: '', capital: null, now: MONDAY + 6 * DAY });
    expect(setups.map(({ key, stats }) => [key, stats.trades, stats.winRate, stats.expectancyR, stats.pnl])).toEqual([
      ['breakout', 3, 2 / 3, 2.5 / 3, 130],
      ['gap', 1, 0, -1, -40],
    ]);
    // The cost of a mistake: its trades, and the R they made, a trade without a stop counted but with no R.
    expect(mistakes.map(({ key, stats }) => [key, stats.trades, stats.totalR])).toEqual([
      ['moved-stop', 2, -1.5],
      ['fomo', 2, -0.5],
    ]);
  });
});

describe('versusBenchmark', () => {
  // A market of thirty closes, up and down by turns, and a curve that moves `times` as much, plus `extra` a day.
  const moves = Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? -0.01 : 0.008));
  const curve = (daily: number[]) => daily.reduce((values, move) => [...values, values.at(-1)! * (1 + move)], [100]);
  const market = curve(moves);
  const following = (times: number, extra = 0) => curve(moves.map((move) => move * times + extra));

  it('reads how much of the market a curve carries, and what it made beyond it', () => {
    const twice = versusBenchmark(following(2), market)!;
    expect(twice.beta).toBeCloseTo(2, 9);
    expect(twice.alphaPct).toBeCloseTo(0, 9);
    expect(twice.correlation).toBeCloseTo(1, 9);
    // A tenth of a percent a day beyond the market, over 252 sessions.
    expect(versusBenchmark(following(1, 0.001), market)!.alphaPct).toBeCloseTo(25.2, 6);
    const against = versusBenchmark(following(-1), market)!;
    expect(against.beta).toBeCloseTo(-1, 9);
    expect(against.correlation).toBeCloseTo(-1, 9);
  });

  it('says nothing on too few closes, closes that do not match, or a market that did not move', () => {
    expect(versusBenchmark(following(1).slice(0, 20), market.slice(0, 20))).toBeNull();
    expect(versusBenchmark(following(1), market.slice(1))).toBeNull();
    expect(versusBenchmark(following(1), market.map(() => 100))).toBeNull();
    // Cash beside a market that moves: no beta, no correlation.
    expect(versusBenchmark(market.map(() => 100), market)).toEqual({ beta: 0, alphaPct: 0, correlation: 0 });
  });
});
