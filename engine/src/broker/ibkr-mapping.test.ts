import { activeStops } from '../../../shared/risk.ts';
import type { AccountPositionsUpdate, OpenOrder } from '@stoqey/ib';
import { describe, expect, it } from 'vitest';
import {
  barTime,
  describeIbkrFailure,
  executionTime,
  ibkrDateTime,
  isBefore,
  isEndOfHistory,
  openRiskPct,
  positionsAfter,
  rawOrdersOf,
  toBar,
  toExecutions,
  type HeldPosition,
  type RawOrder,
  workingOrders,
} from './ibkr-mapping.ts';

describe('dates', () => {
  it('formats an end time in the UTC form IBKR accepts', () => {
    expect(ibkrDateTime(Date.UTC(2026, 10, 2, 14, 5, 9))).toBe('20261102-14:05:09');
  });

  it('reads intraday epoch seconds and daily dates', () => {
    expect(barTime('1793629800')).toBe(1_793_629_800_000);
    expect(barTime('20261102')).toBe(Date.UTC(2026, 10, 2));
    expect(barTime('n/a')).toBeNull();
  });

  it('drops an incomplete bar', () => {
    expect(toBar({ time: '1793629800', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 })).toEqual({
      time: 1_793_629_800_000,
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 10,
    });
    expect(toBar({ time: '1793629800', open: 1, high: 2, low: 0.5 })).toBeNull();
  });
});

describe('openRiskPct', () => {
  const fx = { EUR: 1, USD: 0.9, HKD: 0.11 };
  const aapl: HeldPosition = { conId: 1, symbol: 'AAPL', qty: 10, avgCost: 200, currency: 'USD' };
  const shortAir: HeldPosition = { conId: 2, symbol: 'AIR', qty: -20, avgCost: 150, currency: 'EUR' };

  it('sums what each position loses at its stop, in base currency', () => {
    const stops = [
      { symbol: 'AAPL', action: 'SELL' as const, price: 190, qty: 10 },
      { symbol: 'AIR', action: 'BUY' as const, price: 153, qty: 20 },
    ];
    expect(openRiskPct([aapl, shortAir], stops, fx, 10_000)).toBeCloseTo(((10 * 10 * 0.9 + 20 * 3) / 10_000) * 100);
  });

  it('counts a stop already in profit as no risk', () => {
    expect(openRiskPct([aapl], [{ symbol: 'AAPL', action: 'SELL', price: 210, qty: 10 }], fx, 10_000)).toBe(0);
  });

  it('is unknown when a position is not fully covered by a stop', () => {
    expect(openRiskPct([aapl], [], fx, 10_000)).toBeNaN();
    expect(openRiskPct([aapl], [{ symbol: 'AAPL', action: 'SELL', price: 190, qty: 5 }], fx, 10_000)).toBeNaN();
    expect(openRiskPct([aapl], [{ symbol: 'AAPL', action: 'BUY', price: 190, qty: 10 }], fx, 10_000)).toBeNaN();
  });

  it('is zero without positions', () => {
    expect(openRiskPct([], [], fx, 10_000)).toBe(0);
  });
});

describe('workingOrders', () => {
  const longAapl: HeldPosition = { conId: 1, symbol: 'AAPL', qty: 10, avgCost: 200, currency: 'USD' };
  const DESK = 1;
  const live = (raw: RawOrder[]) => activeStops(workingOrders(raw, [longAapl], DESK));
  const order = (overrides: Partial<RawOrder>): RawOrder => ({
    orderId: 7,
    clientId: DESK,
    permId: 0,
    parentId: 0,
    symbol: 'AAPL',
    conId: 1,
    action: 'SELL',
    orderType: 'STP',
    auxPrice: 190,
    remaining: 10,
    ...overrides,
  });

  it('reads an order that closes a held position as its stop or its target', () => {
    expect(workingOrders([order({}), order({ orderId: 8, orderType: 'LMT', lmtPrice: 220 })], [longAapl], DESK)).toEqual([
      { id: '7', symbol: 'AAPL', action: 'SELL', role: 'stop', price: 190, orderType: 'STP', qty: 10, ownedByDesk: true, bracket: null },
      { id: '8', symbol: 'AAPL', action: 'SELL', role: 'target', price: 220, orderType: 'LMT', qty: 10, ownedByDesk: true, bracket: null },
    ]);
  });

  it('marks as changeable only the orders this desk sent', () => {
    const fromTws = order({ clientId: 0 });
    expect(workingOrders([fromTws], [longAapl], DESK)[0]?.ownedByDesk).toBe(false);
  });

  it('reads the children of a bracket by their type, before the entry fills', () => {
    const roles = workingOrders(
      [
        order({ orderId: 10, action: 'BUY', orderType: 'LMT', lmtPrice: 195 }),
        order({ orderId: 11, parentId: 10, orderType: 'LMT', lmtPrice: 210 }),
        order({ orderId: 12, parentId: 10, orderType: 'STP', auxPrice: 190 }),
      ],
      [],
      DESK,
    );
    expect(roles.map((o) => o.role)).toEqual(['entry', 'target', 'stop']);
    // One bracket, still named once the entry has filled and left the open orders.
    expect(roles.map((o) => o.bracket)).toEqual(['order-10', 'order-10', 'order-10']);
    expect(workingOrders([order({ orderId: 12, parentId: 10, orderType: 'STP', auxPrice: 190 })], [longAapl], DESK)[0]?.bracket).toBe('order-10');
  });

  it('finds the bracket of another client through the OCA group its children share', () => {
    const roles = workingOrders(
      [
        order({ orderId: 0, permId: 501, action: 'BUY', orderType: 'LMT', lmtPrice: 150 }),
        order({ orderId: 0, permId: 502, orderType: 'LMT', lmtPrice: 170, ocaGroup: '501' }),
        order({ orderId: 0, permId: 503, orderType: 'STP', auxPrice: 140, ocaGroup: '501' }),
      ],
      [],
      DESK,
    );
    expect(roles.map((o) => o.bracket)).toEqual(['oca-501', 'oca-501', 'oca-501']);
    expect(roles.map((o) => [o.id, o.role])).toEqual([
      ['501', 'entry'],
      ['502', 'target'],
      ['503', 'stop'],
    ]);
  });

  it('treats an order adding to a position as an entry, and keeps an order at the market without a price', () => {
    expect(workingOrders([order({ action: 'BUY', orderType: 'LMT', lmtPrice: 195 })], [longAapl], DESK)[0]?.role).toBe('entry');
    // Waiting for the open: seen, cancelled and halted like any other.
    expect(workingOrders([order({ action: 'BUY', orderType: 'MKT', auxPrice: undefined, lmtPrice: 0 })], [longAapl], DESK)).toMatchObject([{ role: 'entry', price: null, orderType: 'MKT' }]);
    expect(workingOrders([order({ remaining: 0 })], [longAapl], DESK)).toEqual([]);
  });

  it('places a trailing stop at its trigger price, not at its trailing amount', () => {
    const trailing = order({ orderType: 'TRAIL', auxPrice: 4, trailStopPrice: 196 });
    expect(workingOrders([trailing], [longAapl], DESK)[0]?.price).toBe(196);
    expect(live([trailing, order({ orderId: 8, orderType: 'LMT', lmtPrice: 220 })])).toMatchObject([{ symbol: 'AAPL', action: 'SELL', price: 196, qty: 10 }]);
  });

  it('counts no stop of a bracket whose entry has not filled, and counts it once the entry has filled in part', () => {
    const entry = (remaining: number) => order({ orderId: 20, action: 'BUY', orderType: 'LMT', lmtPrice: 195, remaining });
    const child = order({ orderId: 21, parentId: 20, remaining: 10 });
    expect(live([entry(10), child])).toEqual([]);
    expect(live([entry(6), child])).toHaveLength(1);
    expect(live([child])).toHaveLength(1);
    // Placed from another client: the bracket is the OCA group named after the entry's permId.
    const theirs = [order({ orderId: 0, permId: 600, action: 'BUY', orderType: 'LMT', lmtPrice: 195 }), order({ orderId: 0, permId: 601, ocaGroup: '600' })];
    expect(live(theirs)).toEqual([]);
  });
});

describe('executionTime', () => {
  it('reads both forms the gateway answers in: UTC, or local time with its zone', () => {
    const instant = Date.UTC(2026, 10, 3, 9, 54, 31);
    expect(executionTime('20261103-09:54:31')).toBe(instant);
    expect(executionTime('20261103 10:54:31 MET')).toBe(instant);
    expect(executionTime('20261103 04:54:31 US/Eastern')).toBe(instant);
    expect(executionTime('20260703 10:54:31 Europe/Paris')).toBe(Date.UTC(2026, 6, 3, 8, 54, 31));
    expect(executionTime('3 nov. 2026')).toBeNull();
  });
});

describe('toExecutions', () => {
  const stockFill = { secType: 'STK', symbol: 'DE', currency: 'USD', execId: 'e1', permId: 9, orderRef: 'ref-1', side: 'BOT', shares: 3, price: 667.5, time: '20261103-09:54:31' };
  const fx = { EUR: 1, USD: 0.9, HKD: 0.11 };

  it('reads a stock fill, in UTC, with its commission in the base currency', () => {
    expect(toExecutions([stockFill], [{ execId: 'e1', commission: 1, currency: 'USD' }], fx)).toEqual([
      {
        execId: 'e1',
        permId: 9,
        orderRef: 'ref-1',
        symbol: 'DE',
        currency: 'USD',
        side: 'BUY',
        qty: 3,
        price: 667.5,
        executedAt: Date.UTC(2026, 10, 3, 9, 54, 31),
        fxToBase: 0.9,
        commission: 0.9,
      },
    ]);
  });

  it('leaves the commission for later and waits for the exchange rate before keeping a fill', () => {
    expect(toExecutions([{ ...stockFill, side: 'SLD', orderRef: '' }], [], fx)[0]).toMatchObject({ side: 'SELL', orderRef: null, commission: null });
    expect(toExecutions([stockFill], [], { EUR: 1, USD: Number.NaN, HKD: 0.11 })).toEqual([]);
  });

  it('keeps only stocks in EUR or USD with a readable time', () => {
    const others = [
      { ...stockFill, secType: 'CASH' },
      { ...stockFill, currency: 'GBP' },
      { ...stockFill, time: '20261103 10:54:31 Nowhere/Land' },
    ];
    expect(toExecutions(others, [], fx)).toEqual([]);
  });
});

describe('rawOrdersOf', () => {
  // A stop of AIR (conId 1) as IBKR lists it among the open orders, in a given state.
  const stop = (orderId: number, status: string) =>
    ({
      orderId,
      contract: { conId: 1, symbol: 'AIR' },
      order: { action: 'SELL', orderType: 'STP', auxPrice: 150, totalQuantity: 10, clientId: 1, permId: orderId, parentId: 0 },
      orderState: { status },
      orderStatus: { remaining: 10 },
    }) as unknown as OpenOrder;

  it('leaves out the stops IBKR cancelled or refused, so that they protect nothing', () => {
    const open = [stop(1, 'Submitted'), stop(2, 'Inactive'), stop(3, 'Cancelled'), stop(4, 'ApiCancelled'), stop(5, 'PreSubmitted')];
    const raw = rawOrdersOf(open, () => 'AIR');
    expect(raw.map((o) => o.orderId)).toEqual([1, 5]);
    const held: HeldPosition[] = [{ conId: 1, symbol: 'AIR', qty: 10, avgCost: 150, currency: 'EUR' }];
    expect(activeStops(workingOrders(raw.filter((o) => o.orderId === 1), held, 1))).toHaveLength(1);
    expect(activeStops(workingOrders(rawOrdersOf([stop(2, 'Inactive')], () => 'AIR'), held, 1))).toEqual([]);
  });

  it('names the stock as the desk follows it, or as IBKR does', () => {
    expect(rawOrdersOf([stop(1, 'Submitted')], () => 'AIR.PA')[0]?.symbol).toBe('AIR.PA');
    expect(rawOrdersOf([stop(1, 'Submitted')], () => undefined)[0]?.symbol).toBe('AIR');
  });
});

describe('isBefore', () => {
  const bar = (iso: string) => ({ time: Date.parse(iso), open: 1, high: 1, low: 1, close: 1, volume: 0 });
  const june30 = Date.parse('2026-06-30T12:00:00Z');

  it('keeps a monthly page to the months before the one it ends in', () => {
    expect(isBefore(bar('2026-06-29T12:00:00Z'), june30, '1M')).toBe(false);
    expect(isBefore(bar('2026-05-29T12:00:00Z'), june30, '1M')).toBe(true);
  });

  it('keeps a weekly page to the weeks before, Monday to Sunday', () => {
    // Tuesday 30 June: its week starts Monday the 29th.
    expect(isBefore(bar('2026-06-29T12:00:00Z'), june30, '1W')).toBe(false);
    expect(isBefore(bar('2026-06-26T12:00:00Z'), june30, '1W')).toBe(true);
  });

  it('compares the time alone below the week', () => {
    expect(isBefore(bar('2026-06-29T12:00:00Z'), june30, '1D')).toBe(true);
  });
});

describe('IBKR data errors', () => {
  const failure = (code: number, message: string) => ({ code, error: new Error(message) });

  it('reads the end of a history as such, not as a refusal', () => {
    const none = failure(162, 'Historical Market Data Service error message:HMDS query returned no data: AAPL@SMART Trades');
    expect(isEndOfHistory(none)).toBe(true);
    expect(isEndOfHistory(failure(162, 'Historical Market Data Service error message:API historical data query cancelled: 4'))).toBe(false);
  });

  it('says the login is in use elsewhere only when IBKR says so, and passes other errors on in its words', () => {
    expect(describeIbkrFailure(failure(162, 'Historical Market Data Service error message:Trading TWS session is connected from a different IP address')).message).toMatch(/IBKR refuses the data: your login is already connected elsewhere\./);
    expect(describeIbkrFailure(failure(10197, 'No market data during competing live session')).message).toMatch(/IBKR refuses the data: another session uses the same market data\./);
    expect(describeIbkrFailure(failure(162, 'Historical Market Data Service error message:API historical data query cancelled: 4')).message).toBe(
      'IBKR: API historical data query cancelled: 4',
    );
    expect(describeIbkrFailure(new Error('IBKR does not answer: the gateway lost its connection to the servers.')).message).toBe(
      'IBKR does not answer: the gateway lost its connection to the servers.',
    );
  });
});

describe('positionsAfter', () => {
  const held = (conId: number, symbol: string, pos: number) => ({ account: 'U1', contract: { conId, symbol }, pos, avgCost: 10 });
  const update = (key: 'all' | 'added' | 'changed' | 'removed', positions: ReturnType<typeof held>[], all = positions) =>
    ({ all: new Map([['U1', all]]), ...(key === 'all' ? {} : { [key]: new Map([['U1', positions]]) }) }) as unknown as AccountPositionsUpdate;
  const symbols = (positions: readonly { contract: { symbol?: string } }[]) => positions.map((p) => p.contract.symbol);

  it('keeps every position held when one goes to zero, whatever the library left in its own list', () => {
    const start = positionsAfter([], update('all', [held(1, 'IBKR', 1), held(2, 'CRWV', 53), held(3, 'SPCX', 280), held(4, 'AR', 22)]), 'U1');
    // CRWV sold: the library splices from it to the end of its list, SPCX and AR with it.
    const sold = positionsAfter(start, update('removed', [held(2, 'CRWV', 0)], [held(1, 'IBKR', 1)]), 'U1');
    expect(symbols(sold)).toEqual(['IBKR', 'SPCX', 'AR']);
    const bought = positionsAfter(sold, update('added', [held(5, 'SERV', 1000)], []), 'U1');
    expect(symbols(bought)).toEqual(['IBKR', 'SPCX', 'AR', 'SERV']);
    const changed = positionsAfter(bought, update('changed', [held(3, 'SPCX', 100)], []), 'U1');
    expect(changed.find((p) => p.contract.symbol === 'SPCX')?.pos).toBe(100);
  });
});

describe('workingOrders, at its edges', () => {
  const longAapl: HeldPosition = { conId: 1, symbol: 'AAPL', qty: 10, avgCost: 200, currency: 'USD' };
  const DESK = 1;
  const order = (overrides: Partial<RawOrder>): RawOrder => ({ orderId: 7, clientId: DESK, permId: 0, parentId: 0, symbol: 'AAPL', conId: 1, action: 'SELL', orderType: 'STP', auxPrice: 190, remaining: 10, ...overrides });

  it('reads a stop limit with its limit price, a trailing limit at its trigger, and leaves an unknown type unnamed', () => {
    const [stopLimit] = workingOrders([order({ orderType: 'STP LMT', auxPrice: 190, lmtPrice: 189.5 })], [longAapl], DESK);
    expect(stopLimit).toMatchObject({ role: 'stop', price: 190, orderType: 'STPLMT', limitPrice: 189.5 });
    const [trailing] = workingOrders([order({ orderType: 'TRAIL LIMIT', auxPrice: 2, trailStopPrice: 195, lmtPrice: 194 })], [longAapl], DESK);
    expect(trailing).toMatchObject({ role: 'stop', price: 195 });
    expect(trailing).not.toHaveProperty('orderType');
    expect(trailing).not.toHaveProperty('limitPrice');
    // A stop limit without its limit price yet: the type alone.
    expect(workingOrders([order({ orderType: 'STP LMT', lmtPrice: undefined })], [longAapl], DESK)[0]).not.toHaveProperty('limitPrice');
  });

  it('keeps the currency it knows and the outside-hours flag, nothing of a currency it does not trade', () => {
    expect(workingOrders([order({ currency: 'USD', outsideRth: true })], [longAapl], DESK)[0]).toMatchObject({ currency: 'USD', outsideRth: true });
    const plain = workingOrders([order({ currency: 'SGD', outsideRth: false })], [longAapl], DESK)[0]!;
    expect(plain).not.toHaveProperty('currency');
    expect(plain).not.toHaveProperty('outsideRth');
  });

  it('names an order by its permanent id when it has one, else by its order id, and keeps a trigger at zero as no price', () => {
    expect(workingOrders([order({ permId: 900 })], [longAapl], DESK)[0]!.id).toBe('900');
    expect(workingOrders([order({ permId: 0, orderId: 12 })], [longAapl], DESK)[0]!.id).toBe('12');
    expect(workingOrders([order({ auxPrice: 0 })], [longAapl], DESK)[0]!.price).toBeNull();
  });

  it("reads the desk's exit pairs as exits by their OCA group, whatever the position", () => {
    const pair = [order({ orderId: 30, ocaGroup: 'oca-ref-1' }), order({ orderId: 31, orderType: 'LMT', lmtPrice: 220, ocaGroup: 'oca-ref-1' })];
    expect(workingOrders(pair, [], DESK).map((o) => o.role)).toEqual(['stop', 'target']);
    // No parent and no OCA group among the orders: a child of nothing, judged against the position.
    expect(workingOrders([order({ orderId: 40, ocaGroup: 'tws-oca' })], [], DESK)[0]!.role).toBe('entry');
  });
});

describe('rawOrdersOf, at its edges', () => {
  const open = (patch: Record<string, unknown>) =>
    ({
      orderId: 1,
      contract: { conId: 1, symbol: 'AIR', currency: 'EUR' },
      order: { action: 'SELL', orderType: 'STP', auxPrice: 150, totalQuantity: 10, clientId: 1, permId: 1, parentId: 0 },
      orderState: { status: 'Submitted' },
      orderStatus: { remaining: 10 },
      ...patch,
    }) as unknown as OpenOrder;

  it('leaves out an order without a contract id or with an action it does not know, and falls back on the quantity without a status', () => {
    expect(rawOrdersOf([open({ contract: { conId: 0, symbol: 'AIR' } })], () => 'AIR')).toEqual([]);
    expect(rawOrdersOf([open({ order: { action: 'SSHORT', orderType: 'STP', auxPrice: 150, totalQuantity: 10 } })], () => 'AIR')).toEqual([]);
    const [bare] = rawOrdersOf([open({ orderStatus: undefined, order: { action: 'BUY', orderType: 'LMT', lmtPrice: 150, totalQuantity: 7 } })], () => 'AIR');
    expect(bare).toMatchObject({ remaining: 7, clientId: 0, permId: 0, parentId: 0, action: 'BUY', currency: 'EUR' });
  });
});

describe('IBKR data errors, at their edges', () => {
  it('names a missing subscription, reads a bare failure as text, and keeps the desk’s own words', () => {
    expect(describeIbkrFailure({ code: 354, error: new Error('Requested market data is not subscribed') }).message).toMatch(/IBKR refuses the data: no market data subscription for this stock\./);
    expect(describeIbkrFailure({ code: '354', message: 'odd' }).message).toBe('IBKR: odd');
    expect(describeIbkrFailure('plain text').message).toBe('IBKR: plain text');
    expect(describeIbkrFailure(null).message).toBe('IBKR: null');
    expect(isEndOfHistory(undefined)).toBe(false);
  });
});

describe('toExecutions, at its edges', () => {
  const fill = { secType: 'STK', symbol: 'DE', currency: 'USD', execId: 'e1', permId: 9, orderRef: 'ref-1', side: 'BOT', shares: 3, price: 667.5, time: '20261103-09:54:31' };
  const fx = { EUR: 1, USD: 0.9, HKD: 0.11 };

  it('leaves a commission in a currency it does not trade for later, and a fill without a side or a time out', () => {
    expect(toExecutions([fill], [{ execId: 'e1', commission: 1, currency: 'GBP' }], fx)[0]).toMatchObject({ commission: null });
    // A report without an amount is no commission yet.
    expect(toExecutions([fill], [{ execId: 'e1', currency: 'USD' }], fx)[0]!.commission).toBeNull();
    expect(toExecutions([{ ...fill, side: 'XXX' }], [], fx)).toEqual([]);
    expect(toExecutions([{ ...fill, time: undefined }], [], fx)).toEqual([]);
  });
});
