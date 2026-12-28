import { describe, expect, it, vi } from 'vitest';
import type { Bar, ChartSession, ChartView, Drawing, NewsItem, Period } from '../../../shared/schemas.ts';
import { DAY_MS } from '../../../shared/time.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { screenContext } from '../voice/voice.ts';
import { DESK_CLOCK } from './common.ts';
import type { Screen } from './analysis-tools.ts';

// The IBKR double noting the stock and hours each page is read in, refusing its bars when told, and with a history
// starting later for the stocks given.
class WatchedGateway extends IbkrDouble {
  sessions: (ChartSession | undefined)[] = [];
  symbols: string[] = [];
  refuse = false;
  startsAt = new Map<string, number>();
  constructor() {
    super({ now: () => SIMULATED_NOW, tickMs: 0 });
  }
  override async bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]> {
    this.sessions.push(session);
    this.symbols.push(symbol);
    if (this.refuse) throw new Error('IBKR does not answer');
    return (await super.bars(symbol, period, to, session)).filter((bar) => bar.time >= (this.startsAt.get(symbol) ?? 0));
  }
}
const read = (items: NewsItem[], since: number, left = { noise: 0, unreadable: 0 }) => Promise.resolve({ items, since, ...left });

const headline = (id: number, at: number, text: string): NewsItem => ({ id, headline: text, summary: '', url: `https://www.benzinga.com/news/${id}`, symbols: ['AAPL'], createdAt: new Date(at).toISOString(), category: 'analyst' });
const drawing = (id: string, value: number, patch: Partial<Drawing> = {}): Drawing => ({ id, symbol: 'AAPL', tool: 'horizontalRayLine', points: [{ timestamp: SIMULATED_NOW - 10 * DAY_MS, value }], text: null, ...patch });

async function deskOn(options: Parameters<typeof createDesk>[3] = {}) {
  const gateway = new WatchedGateway();
  const desk = createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW, options);
  const bars = await gateway.bars('AAPL', '1D');
  gateway.sessions = [];
  // The last thirty daily bars in view, the RSI and two averages on the chart.
  const view: ChartView = {
    symbol: 'AAPL',
    period: '1D',
    session: 'regular',
    visible: { from: bars.at(-30)!.time, to: bars.at(-1)!.time },
    indicators: [{ name: 'RSI', params: [14, 14] }, { name: 'MA', params: [20, 50] }],
    shownAnalysis: null,
  };
  return { desk, gateway, bars, view };
}

describe('the screen Hermes reads', () => {
  it('gives the open of the year of a stock listed during it, on the daily bars only, and none while its start is not read', async () => {
    const { desk, gateway, bars, view } = await deskOn();
    const first = bars.at(-60)!;
    gateway.startsAt.set('AAPL', first.time);
    const yearOpen = async (period: Period) => {
      const screen = await desk.screen({ ...view, period, indicators: [{ name: 'DWMYO', params: [] }] });
      const item = screen.indicators.available ? screen.indicators.items[0]! : null;
      return item && 'lines' in item ? (item.lines as Record<string, (number | null)[]>)['Year open']!.at(-1) : 'unread';
    };
    expect(await yearOpen('1D')).toBeCloseTo(first.open, 2);
    // A page of small bars may be empty in the middle of a history: no proof of its start.
    expect(await yearOpen('1h')).toBeNull();
    // A week is stamped with its last day: the listing's may count in the next year.
    expect(await yearOpen('1W')).toBeNull();
    // Listed long before: its year opened on its own first day, whatever the page read.
    gateway.startsAt.clear();
    const firstOfYear = bars.find((bar) => new Date(bar.time).getUTCFullYear() === new Date(SIMULATED_NOW).getUTCFullYear())!;
    expect(await yearOpen('1D')).toBeCloseTo(firstOfYear.open, 2);
  });

  it('holds the indicators with their settings and values on the bars, the drawings on screen, the position, orders, alerts and news', async () => {
    const stockNews = vi.fn((_symbol: string, from: number) => read([headline(1, SIMULATED_NOW - DAY_MS, 'Apple price target raised to $250')], from));
    const { desk, gateway, bars, view } = await deskOn({ stockNews });
    // The trader's level, one he hid in the object tree, one from a set; Hermes' levels of two answered analyses.
    desk.drawings.save(drawing('mine', 190, { text: 'Support' }), SIMULATED_NOW);
    desk.drawings.save(drawing('hidden', 170, { hidden: true }), SIMULATED_NOW);
    const set = desk.drawingSets.save({ id: 'set-1', name: 'Elliott bullish · AAPL', symbol: 'AAPL', lastPrice: null, drawings: [] }, SIMULATED_NOW);
    desk.drawings.save(drawing('from-set', 200, { set: set.id }), SIMULATED_NOW);
    const asked = { symbol: 'AAPL', period: '1D' as const, kind: 'chat' as const, question: 'And then?', indicators: [], visible: null, session: 'regular' as const };
    const older = desk.analyses.create(asked, SIMULATED_NOW - 2 * DAY_MS);
    desk.analyses.record(older.id, { answer: 'Former.', bias: 'neutre', chosenIndicators: [], drawingIds: ['older-level'], plan: null }, SIMULATED_NOW - 2 * DAY_MS);
    const last = desk.analyses.create(asked, SIMULATED_NOW - DAY_MS);
    desk.analyses.record(last.id, { answer: 'Recent.', bias: 'haussier', chosenIndicators: [], drawingIds: ['last-level'], plan: null }, SIMULATED_NOW - DAY_MS);
    desk.drawings.save(drawing('older-level', 180), SIMULATED_NOW);
    desk.drawings.save(drawing('last-level', 185), SIMULATED_NOW);
    // One he drew as he spoke.
    desk.drawings.save(drawing('spoken', 188), SIMULATED_NOW, 'shown');
    desk.priceAlerts.add({ symbol: 'AAPL', currency: 'USD', primaryExchange: 'NASDAQ' }, 210, 190, SIMULATED_NOW, '1D');

    const screen = await desk.screen({ ...view, shownAnalysis: last.id });
    expect(screen).toMatchObject({ symbol: 'AAPL', period: '1D', session: 'regular', visible: { from: DESK_CLOCK.format(view.visible!.from), to: DESK_CLOCK.format(view.visible!.to) } });
    expect(gateway.sessions.every((session) => session === 'regular')).toBe(true);
    // The range in view with the pack's context before it; every indicator's values aligned with those rows.
    if (!screen.bars.available || !screen.indicators.available) throw new Error('bars expected');
    expect(screen.bars.rows.at(-1)![0]).toBe(DESK_CLOCK.format(bars.at(-1)!.time));
    expect(screen.bars.rows.length).toBeGreaterThanOrEqual(30 + 100);
    expect(screen.indicators.items.map((item) => [item.name, 'params' in item ? item.params : null])).toEqual([['RSI', [14, 14]], ['MA', [20, 50]]]);
    for (const item of screen.indicators.items) for (const line of Object.values(item.lines ?? {})) expect(line).toHaveLength(screen.bars.rows.length);
    // On screen: the trader's two, the level of the analysis the page shows and the one spoken of; two hidden.
    expect(screen.drawings).toMatchObject({ available: true, hidden: 2 });
    if (!screen.drawings.available) return;
    expect(screen.drawings.items.map((d) => [d.id, d.author])).toEqual([['mine', 'trader'], ['from-set', 'trader'], ['last-level', 'hermes'], ['spoken', 'hermes']]);
    expect(screen.drawings.items[1]).toMatchObject({ set: 'Elliott bullish · AAPL' });
    // The analysis picked on the page shows its levels instead.
    const picked = await desk.screen({ ...view, shownAnalysis: older.id });
    expect(picked.drawings.available && picked.drawings.items.map((d) => d.id)).toEqual(['mine', 'from-set', 'older-level', 'spoken']);
    expect(screen.position).toMatchObject({ available: true, account: 'paper', held: { symbol: 'AAPL', qty: 20, avgCost: 182.4 } });
    expect(screen.position.available && screen.position.orders.map((o) => o.id)).toEqual(['SIM-AAPL-STOP', 'SIM-AAPL-TARGET']);
    expect(screen.alerts).toMatchObject({ available: true, items: [{ price: 210, direction: 'above', closeUnit: '1D' }] });
    // The news over the range and the week before it, up to now.
    expect(stockNews).toHaveBeenCalledWith('AAPL', view.visible!.from - 7 * DAY_MS, SIMULATED_NOW);
    expect(screen.news).toMatchObject({ available: true, from: DESK_CLOCK.format(view.visible!.from - 7 * DAY_MS), items: [{ headline: 'Apple price target raised to $250', category: 'analyst', url: 'https://www.benzinga.com/news/1' }] });

    // The voice's context: told from the same screen, short.
    const context = screenContext(screen);
    expect(context).toContain('AAPL on 1D, regular hours, range in view from');
    expect(context).toContain('Answer in spoken English.');
    expect(context).toMatch(/RSI\(14, 14\): RSI [\d.]+, [\d.]+, [\d.]+/);
    expect(context).toMatch(/MA\(20, 50\): \S+ 20 [\d.]+, [\d.]+, [\d.]+; \S+ 50 /);
    expect(context).toContain('- horizontalRayLine by the trader "Support": 190 at');
    expect(context).toContain('- horizontalRayLine by you: 185 at');
    expect(context).toContain('(set Elliott bullish · AAPL)');
    expect(context).toContain('and 2 hidden, which the trader does not see');
    expect(context).toContain('Position on AAPL (paper account): {"symbol":"AAPL"');
    expect(context).toContain('SIM-AAPL-STOP');
    expect(context).toContain('"price":210');
    expect(context).toContain('[analyst] Apple price target raised to $250');
    // The bars in view only, no more than thirty rows of them.
    expect(context.split('\n').filter((line) => /^\d{4}-\d{2}-\d{2} /.test(line))).toHaveLength(30);
    expect(context).toContain(`${DESK_CLOCK.format(bars.at(-30)!.time)} `);
    expect(context).not.toContain(`${DESK_CLOCK.format(bars.at(-31)!.time)} `);
    // The voice reads no further back than the bars its summary shows, and tells the same thirty.
    const voiced = await desk.screen({ ...view, shownAnalysis: last.id }, 120);
    expect(voiced.bars.available && voiced.bars.rows).toHaveLength(120);
    expect(screenContext(voiced).split('\n').filter((line) => /^\d{4}-\d{2}-\d{2} /.test(line))).toHaveLength(30);
  });

  it('says what it cannot read, part by part: no news key, a stock outside the US, the bars refused', async () => {
    const { desk, gateway, view } = await deskOn();
    const noKey = await desk.screen(view);
    expect(noKey.news).toMatchObject({ available: false, source: 'Alpaca (Benzinga headlines)', reason: expect.stringContaining('No Alpaca key') });
    expect(screenContext(noKey)).toMatch(/News: not available \(No Alpaca key.*\)\. You do not see them/);

    // A European stock: refused by its contract's currency before any request (one left behind could fail unheard).
    const stockNews = vi.fn((_symbol: string, from: number) => read([], from));
    const airbus = await deskOn({ stockNews });
    const european = await airbus.desk.screen({ ...airbus.view, symbol: 'AIR' });
    expect(european.news).toMatchObject({ available: false, reason: expect.stringContaining('US stocks') });
    expect(stockNews).not.toHaveBeenCalled();
    // A US stock a scan found and not yet followed is read by its listing's currency; one the desk does not know, not.
    await airbus.desk.scanner.run('MOST_ACTIVE', 'US');
    expect(airbus.gateway.instruments().some((i) => i.symbol === 'TSLA')).toBe(false);
    expect((await airbus.desk.screen({ ...airbus.view, symbol: 'TSLA' })).news).toMatchObject({ available: true });
    expect(stockNews).toHaveBeenCalledWith('TSLA', expect.any(Number), expect.any(Number));
    expect((await airbus.desk.screen({ ...airbus.view, symbol: 'ZZZZ' })).news).toMatchObject({ available: false, reason: expect.stringContaining('No news for ZZZZ') });

    gateway.refuse = true;
    const refused = await desk.screen(view);
    expect(refused.bars).toMatchObject({ available: false, source: "the desk's broker, regular hours", reason: 'IBKR does not answer' });
    expect(refused.indicators).toMatchObject({ available: false, reason: 'IBKR does not answer' });
    // The others stand.
    expect(refused.drawings.available && refused.position.available && refused.alerts.available).toBe(true);
    const context = screenContext(refused);
    expect(context).toContain('Bars: not available (IBKR does not answer)');
    expect(context).toContain('Indicators: not available');
    expect(context).toContain('Position on AAPL');
  });

  it('reads the bars in the chart’s hours, the account in proportions in discreet mode, and the latest news of an old range', async () => {
    const stockNews = vi.fn((_symbol: string, from: number) => read([headline(2, from + DAY_MS, 'Apple beats estimates')], from));
    const { desk, gateway, bars, view } = await deskOn({ stockNews });
    desk.prefs.set('hermes', { discreet: true }, SIMULATED_NOW);
    // A range ended two months ago, on the extended hours.
    const old = { from: bars.at(-90)!.time, to: bars.at(-60)!.time };
    const screen: Screen = await desk.screen({ ...view, session: 'extended', visible: old });
    expect(screen.session).toBe('extended');
    expect(gateway.sessions.length).toBeGreaterThan(0);
    expect(gateway.sessions.every((session) => session === 'extended')).toBe(true);
    expect(screen.position).toMatchObject({ available: true, note: expect.stringContaining('Discreet mode'), held: { symbol: 'AAPL', side: 'LONG', weightPct: expect.any(Number) } });
    expect(screen.position.available && screen.position.held).not.toHaveProperty('qty');
    expect(stockNews).toHaveBeenCalledWith('AAPL', old.from - 7 * DAY_MS, old.to);
    expect(stockNews).toHaveBeenCalledWith('AAPL', old.to, SIMULATED_NOW);
    expect(screen.news).toMatchObject({ available: true, to: DESK_CLOCK.format(old.to), latest: { available: true, items: [{ headline: 'Apple beats estimates' }] } });
    const context = screenContext(screen);
    expect(context).toContain('extended hours (pre-market, after-hours and night included)');
    expect(context).toContain('Latest since then:');
    // The latest read failing (a timeout) leaves the range's headlines, and says so.
    stockNews.mockImplementation((_symbol: string, from: number) => (from === old.to ? Promise.reject(new Error('The operation was aborted due to timeout')) : read([headline(3, from + DAY_MS, 'Apple guides higher')], from)));
    const cut = await desk.screen({ ...view, visible: old });
    expect(cut.news).toMatchObject({ available: true, items: [{ headline: 'Apple guides higher' }], latest: { available: false, reason: 'The operation was aborted due to timeout' } });
    expect(screenContext(cut)).toContain('Latest headlines: not available (The operation was aborted due to timeout).');
  });

  it('says how far back the headlines given go and what Alpaca gave that they leave out', async () => {
    // Twenty-five headlines, one a day; two left out as noise, one unreadable.
    const many = Array.from({ length: 25 }, (_, i) => headline(i, SIMULATED_NOW - (i + 1) * DAY_MS, `Headline ${i}`));
    const { desk, view } = await deskOn({ stockNews: (_symbol, from) => read(many, from, { noise: 2, unreadable: 1 }) });
    const { news } = await desk.screen(view);
    // The twenty newest given: they cover from the twentieth, not from the window's start.
    expect(news).toMatchObject({ available: true, from: DESK_CLOCK.format(SIMULATED_NOW - 20 * DAY_MS), leftOut: { noise: 2, unreadable: 1 } });
    expect(news.available && news.items).toHaveLength(20);
    const none = await deskOn({ stockNews: (_symbol, from) => read([], from, { noise: 0, unreadable: 3 }) });
    expect(screenContext(await none.desk.screen(none.view))).toMatch(/No headline on AAPL from .* to .*\. \(0 left out as noise, 3 unreadable\.\)/);
  });

  it('reads a comparative strength’s benchmark once, and marks the strength missing before the benchmark’s first bar', async () => {
    const { desk, gateway, bars, view } = await deskOn();
    const twice = { ...view, indicators: [{ name: 'RS', params: [50], benchmark: 'NVDA' }, { name: 'RS', params: [20], benchmark: 'NVDA' }] };
    const screen = await desk.screen(twice);
    expect(gateway.symbols.filter((symbol) => symbol === 'NVDA')).toHaveLength(1);
    expect(screen.indicators.available && screen.indicators.items.map((item) => 'lines' in item && !('incomplete' in item))).toEqual([true, true]);
    // The benchmark's history starting within the bars given: the values before it are null, and said so.
    const first = bars.at(-50)!.time;
    gateway.startsAt.set('NVDA', first);
    const late = await desk.screen({ ...view, indicators: [{ name: 'RS', params: [50], benchmark: 'NVDA' }] });
    if (!late.indicators.available) throw new Error('indicators expected');
    expect(late.indicators.items[0]).toMatchObject({ benchmark: 'NVDA', incomplete: { nullBefore: DESK_CLOCK.format(first), benchmarkRead: { from: DESK_CLOCK.format(first), history: 'complete' } } });
  });
});
