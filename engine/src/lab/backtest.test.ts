import { describe, expect, it } from 'vitest';
import { LAB_DEFAULTS } from '../../../shared/lab.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import type { Bar } from '../../../shared/schemas.ts';
import { DAY_MS } from '../../../shared/time.ts';
import { BacktestInput, runBacktest, type BacktestData } from './backtest.ts';
import { evaluator, parseExpr } from './rule-expr.ts';

const T0 = Date.UTC(2021, 0, 4);
const bar = (i: number, open: number, close: number, spread = 0.1): Bar => ({ time: T0 + i * DAY_MS, open, high: Math.max(open, close) + spread, low: Math.min(open, close) - spread, close, volume: 10_000_000 });

// Ten flat bars at 10, a breakout to 11, then half a point a day.
function stock(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 10; i++) bars.push(bar(i, 10, 10));
  bars.push({ time: T0 + 10 * DAY_MS, open: 10, high: 11.1, low: 9.9, close: 11, volume: 10_000_000 });
  for (let i = 11; i < 20; i++) {
    const open = bars[i - 1]!.close;
    bars.push(bar(i, open, open + 0.5));
  }
  return bars;
}
const flat = Array.from({ length: 20 }, (_, i) => bar(i, 100, 100 + i * 0.1));

describe('rule expressions', () => {
  it('reads fields, indicators, bars back and the benchmark at a bar, never after it', () => {
    const read = evaluator(stock(), flat);
    expect(read.number(parseExpr('SMA(3)'), 12)).toBeCloseTo((11 + 11.5 + 12) / 3);
    expect(read.number(parseExpr('close[2] + 1'), 12)).toBe(12);
    expect(read.number(parseExpr('HIGHEST(5)[1]'), 10)).toBeCloseTo(10.1);
    expect(read.number(parseExpr('bench.close'), 3)).toBeCloseTo(100.3);
    expect(read.condition(parseExpr('close crosses_above HIGHEST(5)[1] and bench.close > bench.SMA(3)'), 10)).toBe(true);
    expect(read.condition(parseExpr('close crosses_above HIGHEST(5)[1]'), 12)).toBe(false);
    // Not yet defined: false, not an error.
    expect(read.condition(parseExpr('close > SMA(50)'), 12)).toBe(false);
  });

  it('refuses what it cannot read, saying where', () => {
    expect(() => parseExpr('close > SMB(20)')).toThrow(/Nom inconnu « SMB »/);
    expect(() => parseExpr('RSI(14, high)')).toThrow(/RSI ne prend que sa période/);
    expect(() => parseExpr('close > (SMA(20)')).toThrow(/« \) » attendu/);
    expect(() => parseExpr('close > SMA(500)')).toThrow(/de 1 à 300/);
  });
});

describe('runBacktest', () => {
  const data = (to = 15): BacktestData => ({
    stocks: [{ symbol: 'AAA', currency: 'USD', minTick: 0.01, sector: 'Tech', bars: stock().slice(0, to + 1), reports: [] }],
    benchmark: flat,
    from: T0,
    to: T0 + to * DAY_MS,
    capital: 10_000,
    fxToBase: { EUR: 1, USD: 1, HKD: 1 },
    limits: DEFAULT_LIMIT_CONFIG,
    minDollarVolume: LAB_DEFAULTS.minDollarVolume,
  });
  const spec = (over: Record<string, unknown> = {}) => BacktestInput.parse({ name: 'cassure', hypothesis: 'Une cassure de range tient sur un marché calme.', entry: 'close > HIGHEST(5)[1]', stop: 'LOWEST(3)', target_r: 2, ...over });

  it('plays the rules bar by bar with the ledger: entry at the next open, slipped a tick, out at the target in R', () => {
    const outcome = runBacktest(spec(), data());
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.trades).toHaveLength(1);
    const [trade] = outcome.trades;
    // Signal at bar 10 (close 11 over the 5-bar high 10.1), entry at bar 11's open 11 and a tick, stop at the 3-bar low
    // 9.9, target 2 R from the signal's close: 13.2, reached on bar 15.
    expect(trade).toMatchObject({ symbol: 'AAA', entry: 11.01, exit: 13.2, how: 'target' });
    expect(trade!.r).toBeGreaterThan(1.9);
    expect(outcome.result).toMatchObject({ trades: 1, symbols: 1, benchmarkReturnPct: 1.5 });
    expect(outcome.result.returnPct).toBeGreaterThan(1.9);
  });

  it('ends a trade on its exit rule at the next open, and counts the trades still open at the end', () => {
    const exited = runBacktest(spec({ target_r: undefined, exit: 'close > 12.2' }), data());
    expect(exited.kind === 'ok' && exited.trades[0]).toMatchObject({ how: 'exit', exit: 12.49 });
    const held = runBacktest(spec({ target_r: undefined }), data(13));
    expect(held.kind === 'ok' && held.trades[0]).toMatchObject({ how: 'end', exit: 12.5 });
  });

  it('refuses a rule it cannot read, a condition where a price is due, and a risk past the run’s limit', () => {
    expect(runBacktest(spec({ entry: 'close > SMB(3)' }), data())).toMatchObject({ kind: 'refused', reason: expect.stringContaining('entry') });
    expect(runBacktest(spec({ stop: 'close > 3' }), data())).toMatchObject({ kind: 'refused', reason: expect.stringContaining('un nombre est attendu') });
    expect(runBacktest(spec({ risk_pct: 5 }), data())).toMatchObject({ kind: 'refused', reason: expect.stringContaining('limite du run') });
  });
});
