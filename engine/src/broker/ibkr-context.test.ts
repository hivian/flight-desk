import { IBApiTickType, MarketDataType, WhatToShow, type Contract, type IBApiNext, type MarketDataUpdate } from '@stoqey/ib';
import { EMPTY, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { Bar, Company } from '../../../shared/schemas.ts';
import { MINUTE_MS } from '../../../shared/time.ts';
import { marketContextOf } from './ibkr-context.ts';

// A stock's market context read from a broker that is a few spies: each part answered or refused on its own, the
// context still whole. Nothing here opens a socket.
const NOW = Date.UTC(2026, 10, 5, 15);
const TODAY = '2026-11-05';
const DAY_S = 86_400;
// `count` daily bars closing on a line from `from` to `to`, as IBKR gives them: epoch seconds as text.
const rawBars = (count: number, from: number, to: number) =>
  Array.from({ length: count }, (_, i) => {
    const close = from + ((to - from) * i) / Math.max(1, count - 1);
    return { time: String(1_700_000_000 + i * DAY_S), open: close, high: close + 1, low: close - 1, close, volume: 1000 };
  });
const bars = (count: number, from: number, to: number): Bar[] => rawBars(count, from, to).map((raw) => ({ ...raw, time: Number(raw.time) * 1000 }));
const ticks = (entries: [IBApiTickType, number][]): MarketDataUpdate => ({ all: new Map(entries.map(([type, value]) => [type, { value, ingressTm: 0 }])) });
const contract: Contract = { conId: 265598, symbol: 'AAPL', currency: 'USD' };
const company = (patch: Partial<Company> = {}): Company => ({ name: 'Apple', sector: 'Information Technology', industry: 'Technology Hardware', country: 'US', employees: null, website: null, earnings: [], dividends: [], splits: [], ...patch });

type Answers = {
  closes?: (symbol: string, what: WhatToShow) => unknown[] | Error;
  shortable?: Observable<MarketDataUpdate>;
  option?: (leg: Contract) => Observable<MarketDataUpdate>;
  params?: unknown[] | Error;
};
function fakeIb({ closes = () => [], shortable = EMPTY, option = () => EMPTY, params = [] }: Answers = {}) {
  const ib = {
    getHistoricalData: vi.fn(async (c: Contract, _end: unknown, _duration: string, _size: unknown, what: WhatToShow) => {
      const answer = closes(c.symbol!, what);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
    getMarketData: vi.fn((c: Contract, generic: string) => (c.secType === 'OPT' ? option(c) : generic === '236' ? shortable : EMPTY)),
    getSecDefOptParams: vi.fn(async () => {
      if (params instanceof Error) throw params;
      return params;
    }),
    setMarketDataType: vi.fn(),
  };
  return ib;
}
const read = (ib: ReturnType<typeof fakeIb>, patch: Partial<Parameters<typeof marketContextOf>[0]> = {}) =>
  marketContextOf({ ib: ib as unknown as IBApiNext, contract, symbol: 'AAPL', dailyBars: async () => bars(130, 100, 160), company: company(), today: TODAY, now: NOW, ...patch });

// Every index answered: the S&P 500 and the Nasdaq 100 up ten percent over the year, the VIX at 18, the IV at 30 %
// today after a year between 20 and 40.
const indices = (symbol: string, what: WhatToShow): unknown[] => {
  if (what === WhatToShow.OPTION_IMPLIED_VOLATILITY) return [...rawBars(250, 0.2, 0.4), ...rawBars(1, 0.3, 0.3)];
  if (symbol === 'VIX') return rawBars(5, 17, 18);
  if (symbol === 'XLK') return rawBars(250, 100, 130);
  return rawBars(250, 4000, 4400);
};
const chain = [{ exchange: 'SMART', expirations: ['20261120', '20261218', '20270115'], strikes: [150, 155, 160, 165] }];
const quoted = (leg: Contract) => of(ticks([[IBApiTickType.BID, leg.right === 'C' ? 4 : 3], [IBApiTickType.ASK, leg.right === 'C' ? 5 : 4]]));

describe('marketContextOf', () => {
  it('reads every part: the shortable ticks, the IV against its year, the strength against the indices and the sector, the regime, the straddles', async () => {
    const ib = fakeIb({ closes: indices, shortable: of(ticks([[IBApiTickType.SHORTABLE, 3], [IBApiTickType.SHORTABLE_SHARES, 5_000_000]])), option: quoted, params: chain });
    const context = await read(ib, { company: company({ earnings: [{ date: '2026-12-01' } as Company['earnings'][number]] }) });
    expect(context).toMatchObject({ symbol: 'AAPL', at: NOW, shortable: { level: 'easy', shares: 5_000_000 } });
    expect(context.impliedVolatility).toMatchObject({ currentPct: 30, lowPct: 20, highPct: 40, days: 251, rankPct: 50 });
    // Against the S&P 500, the Nasdaq 100 and the technology SPDR, over 20, 60 and 120 sessions each.
    expect(context.relativeStrength.map((rs) => rs.benchmark)).toEqual(['SPX', 'SPX', 'SPX', 'NDX', 'NDX', 'NDX', 'XLK', 'XLK', 'XLK']);
    expect(context.relativeStrength[0]).toMatchObject({ sessions: 20 });
    expect(context.relativeStrength[0]!.differencePct).toBeCloseTo(context.relativeStrength[0]!.stockPct - context.relativeStrength[0]!.benchmarkPct);
    expect(context.regime.vix).toBe(18);
    expect(context.regime.spx).toMatchObject({ last: 4400 });
    expect(context.regime.spx!.ma50).toBeGreaterThan(context.regime.spx!.ma200!);
    // The straddle at the strike nearest the spot (160), to the nearest expiry and to the first after the report.
    expect(context.impliedMove).toEqual([
      { kind: 'nearest', expiry: '20261120', strike: 160, straddle: 8, spot: 160, movePct: 5 },
      { kind: 'earnings', expiry: '20261218', strike: 160, straddle: 8, spot: 160, movePct: 5 },
    ]);
    // The options read delayed, the stocks' type put back after.
    expect(ib.setMarketDataType.mock.calls.map((c) => c[0])).toEqual([MarketDataType.DELAYED, MarketDataType.REALTIME]);
    // The ETF read as a stock on SMART.
    expect(ib.getHistoricalData.mock.calls.some((c) => (c[0] as Contract).symbol === 'XLK' && (c[0] as Contract).exchange === 'SMART')).toBe(true);
  });

  it('gives a context with every part unknown when the broker refuses them all', async () => {
    const ib = fakeIb({ closes: () => new Error('162 no data'), params: new Error('no options') });
    const context = await read(ib, { dailyBars: async () => Promise.reject(new Error('no bars')), company: null, now: NOW + 20 * MINUTE_MS });
    expect(context).toEqual({ symbol: 'AAPL', at: NOW + 20 * MINUTE_MS, shortable: null, impliedVolatility: null, relativeStrength: [], regime: { vix: null, spx: null }, impliedMove: [] });
    // No company, no sector ETF asked for; the three indices and the IV were.
    expect(ib.getHistoricalData.mock.calls.map((c) => (c[0] as Contract).symbol).sort()).toEqual(['AAPL', 'NDX', 'SPX', 'VIX']);
  });

  it('reads the shortable level alone when the shares never come, the shares alone without the level, none without ticks', async () => {
    const now = NOW + 40 * MINUTE_MS;
    expect((await read(fakeIb({ shortable: of(ticks([[IBApiTickType.SHORTABLE, 2]])) }), { now })).shortable).toEqual({ level: 'available', shares: null });
    expect((await read(fakeIb({ shortable: of(ticks([[IBApiTickType.SHORTABLE, 1], [IBApiTickType.SHORTABLE_SHARES, 100]])) }), { now })).shortable).toEqual({ level: 'hard', shares: 100 });
    expect((await read(fakeIb({ shortable: of(ticks([[IBApiTickType.SHORTABLE_SHARES, 100]])) }), { now })).shortable).toEqual({ level: null, shares: 100 });
    expect((await read(fakeIb(), { now })).shortable).toBeNull();
  });

  it('keeps the indices’ closes a quarter of an hour, for every stock, and forgets a failure at once', async () => {
    const now = NOW + 60 * MINUTE_MS;
    const ib = fakeIb({ closes: indices });
    await read(ib, { now });
    await read(ib, { now: now + 14 * MINUTE_MS, symbol: 'MSFT' });
    const spxReads = () => ib.getHistoricalData.mock.calls.filter((c) => (c[0] as Contract).symbol === 'SPX').length;
    expect(spxReads()).toBe(1);
    await read(ib, { now: now + 16 * MINUTE_MS });
    expect(spxReads()).toBe(2);
    const failing = fakeIb({ closes: () => new Error('down') });
    await read(failing, { now: now + 40 * MINUTE_MS });
    await read(failing, { now: now + 41 * MINUTE_MS });
    expect(failing.getHistoricalData.mock.calls.filter((c) => (c[0] as Contract).symbol === 'SPX')).toHaveLength(2);
  });

  it('prices no straddle without a contract id, a chain, a strike or a spot', async () => {
    const now = NOW + 120 * MINUTE_MS;
    expect((await read(fakeIb({ option: quoted, params: chain }), { now, contract: { symbol: 'AAPL', currency: 'USD' } })).impliedMove).toEqual([]);
    expect((await read(fakeIb({ option: quoted, params: [] }), { now })).impliedMove).toEqual([]);
    expect((await read(fakeIb({ option: quoted, params: [{ exchange: 'SMART', expirations: ['20261120'], strikes: [] }] }), { now })).impliedMove).toEqual([]);
    expect((await read(fakeIb({ option: quoted, params: chain }), { now, dailyBars: async () => [] })).impliedMove).toEqual([]);
  });

  it('takes the first chain without a SMART one, prices one straddle when both expiries meet, none past the last expiry or without a quote', async () => {
    const now = NOW + 140 * MINUTE_MS;
    const cboe = [{ exchange: 'CBOE', expirations: ['20261120'], strikes: [160] }];
    // The report falls before the nearest expiry: one and the same straddle.
    const same = await read(fakeIb({ option: quoted, params: cboe }), { now, company: company({ earnings: [{ date: '2026-11-10' } as Company['earnings'][number]] }) });
    expect(same.impliedMove.map((m) => m.kind)).toEqual(['nearest']);
    // A report past every expiry known: nothing to price it with.
    const late = await read(fakeIb({ option: quoted, params: cboe }), { now, company: company({ earnings: [{ date: '2027-06-01' } as Company['earnings'][number]] }) });
    expect(late.impliedMove.map((m) => m.kind)).toEqual(['nearest']);
    // The put never quoted: no straddle.
    const half = (leg: Contract) => (leg.right === 'C' ? quoted(leg) : EMPTY);
    expect((await read(fakeIb({ option: half, params: cboe }), { now })).impliedMove).toEqual([]);
    // Today past every expiry: nothing.
    expect((await read(fakeIb({ option: quoted, params: cboe }), { now, today: '2026-12-31' })).impliedMove).toEqual([]);
  });

  it('prices an option at the middle of its quote, else its last trade, else its close, and ignores an empty tick', async () => {
    const now = NOW + 160 * MINUTE_MS;
    const cboe = [{ exchange: 'CBOE', expirations: ['20261120'], strikes: [160] }];
    const straddle = async (option: (leg: Contract) => Observable<MarketDataUpdate>) => (await read(fakeIb({ option, params: cboe }), { now })).impliedMove[0]?.straddle;
    // Delayed quotes count as quotes; a zero bid is no bid, the last trade stands in.
    expect(await straddle(() => of(ticks([[IBApiTickType.DELAYED_BID, 2], [IBApiTickType.DELAYED_ASK, 4]])))).toBe(6);
    expect(await straddle(() => of(ticks([[IBApiTickType.BID, 0], [IBApiTickType.ASK, 4], [IBApiTickType.LAST, 2.5]])))).toBe(5);
    expect(await straddle(() => of(ticks([[IBApiTickType.DELAYED_CLOSE, 1.5]])))).toBe(3);
    // Sizes alone are no quote yet: the stream is read until a price comes.
    const prices = of(ticks([[IBApiTickType.BID_SIZE, 10]]), ticks([[IBApiTickType.LAST, 2]]));
    expect(await straddle(() => prices)).toBe(4);
  });
});
