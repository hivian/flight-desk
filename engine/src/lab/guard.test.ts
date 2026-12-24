import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMIT_CONFIG } from '../trading/limit-store.ts';
import type { LabOrder } from '../../../shared/lab.ts';
import { guardOrder, openRisk, type GuardContext, type GuardInput } from './guard.ts';

const context = (overrides: Partial<GuardContext> = {}): GuardContext => ({
  nav: 10_000,
  cash: 10_000,
  fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 },
  limits: DEFAULT_LIMIT_CONFIG,
  positions: [],
  orders: [],
  tradesToday: 0,
  dayPnl: 0,
  last: 101,
  lastClose: () => 101,
  sectorOf: (symbol) => ({ AIR: 'Industrie', SAF: 'Industrie', HO: 'Industrie', MC: 'Luxe' })[symbol] ?? null,
  ...overrides,
});

const order = (overrides: Partial<GuardInput> = {}): GuardInput => ({ symbol: 'AIR', currency: 'EUR', side: 'LONG', orderType: 'LMT', entry: 100, stop: 95, target: 110, riskPct: 1, ...overrides });

describe('guardOrder', () => {
  it('sizes the order from the risk in percent of the NAV and passes it with its checks', () => {
    const result = guardOrder(order(), context());
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.qty).toBe(20);
    expect(result.plan).toEqual({ side: 'LONG', entry: 100, stop: 95, target: 110 });
    expect(result.checks.every((c) => c.state !== 'breached')).toBe(true);
  });

  it('measures an order at the market from the last close', () => {
    const result = guardOrder(order({ orderType: 'MKT', entry: null }), context({ last: 102 }));
    expect(result).toMatchObject({ kind: 'ok', plan: { entry: 102 } });
  });

  it('refuses a breached limit, naming it, with no waiver', () => {
    const result = guardOrder(order({ qty: 100, riskPct: undefined }), context());
    expect(result.kind).toBe('refused');
    if (result.kind !== 'refused') return;
    expect(result.reason).toContain('Limit breached:');
    expect(result.reason).toContain('Risk on this trade');
  });

  it('refuses a stop already crossed and a stop on the wrong side', () => {
    expect(guardOrder(order(), context({ last: 94 }))).toMatchObject({ kind: 'refused' });
    expect(guardOrder(order({ stop: 105 }), context())).toMatchObject({ kind: 'refused' });
  });

  it('refuses what the cash cannot pay, the entries waiting counted', () => {
    const wide = { ...DEFAULT_LIMIT_CONFIG, limits: { ...DEFAULT_LIMIT_CONFIG.limits, POSITION_PCT: 200, TRADE_RISK_PCT: 50, DAY_LOSS_PCT: 50 } };
    expect(guardOrder(order({ qty: 150, riskPct: undefined }), context({ limits: wide }))).toMatchObject({ kind: 'refused', reason: expect.stringContaining('available (no margin account).') });
    const waiting = { id: 'e', symbol: 'TTE', currency: 'EUR' as const, side: 'LONG' as const, role: 'entry' as const, orderType: 'LMT' as const, price: 50, qty: 100, bracket: 'b', status: 'working' as const, placedAt: 0, filledAt: null, decision: null };
    expect(guardOrder(order({ qty: 60, riskPct: undefined }), context({ limits: wide, orders: [waiting] }))).toMatchObject({ kind: 'refused', reason: expect.stringContaining('available (no margin account).') });
    expect(guardOrder(order({ qty: 40, riskPct: undefined }), context({ limits: wide, orders: [waiting] }))).toMatchObject({ kind: 'ok', qty: 40 });
  });

  it('refuses an order against a position held the other way, and a size under one share', () => {
    const short = { symbol: 'AIR', currency: 'EUR' as const, qty: -10, avgCost: 100, marketPrice: 101 };
    expect(guardOrder(order(), context({ positions: [short] }))).toMatchObject({ kind: 'refused', reason: expect.stringContaining('the other way') });
    expect(guardOrder(order({ riskPct: 0.001 }), context())).toMatchObject({ kind: 'refused', reason: expect.stringContaining('At least one share') });
    expect(guardOrder(order({ riskPct: undefined }), context())).toMatchObject({ kind: 'refused' });
  });

  it('counts the day: a fourth trade passes, a fifth is refused', () => {
    expect(guardOrder(order(), context({ tradesToday: 3 }))).toMatchObject({ kind: 'ok' });
    expect(guardOrder(order(), context({ tradesToday: 4 }))).toMatchObject({ kind: 'refused', reason: expect.stringContaining('Trades today') });
  });

  const leg = (bracket: string, symbol: string, role: LabOrder['role'], price: number | null, qty: number): LabOrder => ({ id: `${bracket}-${role}`, symbol, currency: 'EUR', side: 'LONG', role, orderType: role === 'entry' ? 'LMT' : role === 'stop' ? 'STP' : 'LMT', price, qty, bracket, status: 'working', placedAt: 0, filledAt: null, decision: null });

  it('measures the risk open at once: waiting entries to their stops, positions from their last close, uncovered shares whole', () => {
    const positions = [{ symbol: 'MC', currency: 'EUR' as const, qty: 10, avgCost: 90, marketPrice: 100 }];
    // A position half covered by a stop 5 under the close: 5 shares at 5, 5 shares at 100; an entry of 20 at 50 to 48.
    const orders = [leg('p', 'MC', 'stop', 95, 5), leg('e', 'SAF', 'entry', 50, 20), leg('e', 'SAF', 'stop', 48, 20)];
    expect(openRisk({ positions, orders, fxToBase: { EUR: 1, USD: 1, HKD: 1 }, lastClose: () => null })).toBe(5 * 5 + 5 * 100 + 20 * 2);
    // A stop above the close locks a gain: it risks nothing.
    expect(openRisk({ positions, orders: [leg('p', 'MC', 'stop', 101, 10)], fxToBase: { EUR: 1, USD: 1, HKD: 1 }, lastClose: () => null })).toBe(0);
  });

  it('refuses an order that takes the risk open at once past its cap', () => {
    // 3.5 % already open: an entry of 70 to a stop 5 under it, on a NAV of 10 000.
    const orders = [leg('a', 'MC', 'entry', 100, 70), leg('a', 'MC', 'stop', 95, 70)];
    const result = guardOrder(order({ riskPct: 1 }), context({ orders }));
    expect(result).toMatchObject({ kind: 'refused', reason: expect.stringContaining('Total open risk 4.50%') });
    expect(guardOrder(order({ riskPct: 0.5 }), context({ orders })).kind).toBe('ok');
  });

  it('refuses a third stock of a sector held or waiting', () => {
    const orders = [leg('b', 'HO', 'entry', 100, 1), leg('b', 'HO', 'stop', 99, 1)];
    const positions = [{ symbol: 'SAF', currency: 'EUR' as const, qty: 1, avgCost: 100, marketPrice: 100 }];
    expect(guardOrder(order(), context({ orders, positions }))).toMatchObject({ kind: 'refused', reason: expect.stringContaining('Sector Industrie already taken by SAF, HO') });
    expect(guardOrder(order(), context({ orders })).kind).toBe('ok');
  });
});
