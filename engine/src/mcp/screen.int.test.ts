import { describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../shared/i18n.ts';
import type { Bar, ChartSession, ChartView, Drawing, NewsItem, Period } from '../../../shared/schemas.ts';
import { DAY_MS } from '../../../shared/time.ts';
import { FakeGateway } from '../broker/fake-gateway.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { screenContext } from '../voice/voice.ts';
import { DESK_CLOCK } from './common.ts';
import type { Screen } from './analysis-tools.ts';

// The simulated broker noting the hours each page is read in, and refusing its bars when told.
class WatchedGateway extends FakeGateway {
  sessions: (ChartSession | undefined)[] = [];
  refuse = false;
  constructor() {
    super({ now: () => SIMULATED_NOW, tickMs: 0 });
  }
  override async bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]> {
    this.sessions.push(session);
    if (this.refuse) throw new Error('IBKR ne répond pas');
    return super.bars(symbol, period, to, session);
  }
}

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
  it('holds the indicators with their settings and values on the bars, the drawings on screen, the position, orders, alerts and news', async () => {
    const stockNews = vi.fn((_symbol: string, from: number) => Promise.resolve({ items: [headline(1, SIMULATED_NOW - DAY_MS, 'Apple price target raised to $250')], since: from }));
    const { desk, gateway, bars, view } = await deskOn({ stockNews });
    // The trader's level, one he hid in the object tree, one from a set; Hermes' levels of two answered analyses.
    desk.drawings.save(drawing('mine', 190, { text: 'Support' }), SIMULATED_NOW);
    desk.drawings.save(drawing('hidden', 170, { hidden: true }), SIMULATED_NOW);
    const set = desk.drawingSets.save({ id: 'set-1', name: 'Elliott haussier · AAPL', symbol: 'AAPL', lastPrice: null, drawings: [] }, SIMULATED_NOW);
    desk.drawings.save(drawing('from-set', 200, { set: set.id }), SIMULATED_NOW);
    const asked = { symbol: 'AAPL', period: '1D' as const, kind: 'chat' as const, question: 'Et alors ?', indicators: [], visible: null, session: 'regular' as const };
    const older = desk.analyses.create(asked, SIMULATED_NOW - 2 * DAY_MS);
    desk.analyses.record(older.id, { answer: 'Ancienne.', bias: 'neutre', chosenIndicators: [], drawingIds: ['older-level'], plan: null }, SIMULATED_NOW - 2 * DAY_MS);
    const last = desk.analyses.create(asked, SIMULATED_NOW - DAY_MS);
    desk.analyses.record(last.id, { answer: 'Récente.', bias: 'haussier', chosenIndicators: [], drawingIds: ['last-level'], plan: null }, SIMULATED_NOW - DAY_MS);
    desk.drawings.save(drawing('older-level', 180), SIMULATED_NOW);
    desk.drawings.save(drawing('last-level', 185), SIMULATED_NOW);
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
    // On screen: the trader's two and the level of the analysis the page shows; two hidden.
    expect(screen.drawings).toMatchObject({ available: true, hidden: 2 });
    if (!screen.drawings.available) return;
    expect(screen.drawings.items.map((d) => [d.id, d.author])).toEqual([['mine', 'trader'], ['from-set', 'trader'], ['last-level', 'hermes']]);
    expect(screen.drawings.items[1]).toMatchObject({ set: 'Elliott haussier · AAPL' });
    // The analysis picked on the page shows its levels instead.
    const picked = await desk.screen({ ...view, shownAnalysis: older.id });
    expect(picked.drawings.available && picked.drawings.items.map((d) => d.id)).toEqual(['mine', 'from-set', 'older-level']);
    expect(screen.position).toMatchObject({ available: true, account: 'paper', held: { symbol: 'AAPL', qty: 20, avgCost: 182.4 } });
    expect(screen.position.available && screen.position.orders.map((o) => o.id)).toEqual(['SIM-AAPL-STOP', 'SIM-AAPL-TARGET']);
    expect(screen.alerts).toMatchObject({ available: true, items: [{ price: 210, direction: 'above', closeUnit: '1D' }] });
    // The news over the range and the week before it, up to now.
    expect(stockNews).toHaveBeenCalledWith('AAPL', view.visible!.from - 7 * DAY_MS, SIMULATED_NOW);
    expect(screen.news).toMatchObject({ available: true, from: DESK_CLOCK.format(view.visible!.from - 7 * DAY_MS), items: [{ headline: 'Apple price target raised to $250', category: 'analyst', url: 'https://www.benzinga.com/news/1' }] });

    // The voice's context: told from the same screen, short.
    const context = screenContext(screen);
    expect(context).toContain('AAPL on 1D, regular hours, range in view from');
    expect(context).toContain('answer in spoken French, with tu');
    expect(context).toMatch(/RSI\(14, 14\): RSI [\d.]+, [\d.]+, [\d.]+/);
    expect(context).toMatch(/MA\(20, 50\): \S+ 20 [\d.]+, [\d.]+, [\d.]+; \S+ 50 /);
    expect(context).toContain('- horizontalRayLine by the trader « Support »: 190 at');
    expect(context).toContain('- horizontalRayLine by you: 185 at');
    expect(context).toContain('(set Elliott haussier · AAPL)');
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
    setLanguage('en');
    try {
      expect(screenContext(screen)).toContain('answer in spoken English');
    } finally {
      setLanguage('fr');
    }
  });

  it('says what it cannot read, part by part: no news key, a stock outside the US, the bars refused', async () => {
    const { desk, gateway, view } = await deskOn();
    const noKey = await desk.screen(view);
    expect(noKey.news).toMatchObject({ available: false, source: 'Alpaca (Benzinga headlines)', reason: expect.stringContaining('Pas de clé Alpaca') });
    expect(screenContext(noKey)).toMatch(/News: not available \(Pas de clé Alpaca.*\)\. You do not see them/);

    const stockNews = vi.fn(() => Promise.resolve({ items: [], since: 0 }));
    const airbus = await deskOn({ stockNews });
    const european = await airbus.desk.screen({ ...airbus.view, symbol: 'AIR' });
    expect(european.news).toMatchObject({ available: false, reason: expect.stringContaining('actions américaines') });

    gateway.refuse = true;
    const refused = await desk.screen(view);
    expect(refused.bars).toMatchObject({ available: false, source: "the desk's broker, regular hours", reason: 'IBKR ne répond pas' });
    expect(refused.indicators).toMatchObject({ available: false, reason: 'IBKR ne répond pas' });
    // The others stand.
    expect(refused.drawings.available && refused.position.available && refused.alerts.available).toBe(true);
    const context = screenContext(refused);
    expect(context).toContain('Bars: not available (IBKR ne répond pas)');
    expect(context).toContain('Indicators: not available');
    expect(context).toContain('Position on AAPL');
  });

  it('reads the bars in the chart’s hours, the account in proportions in discreet mode, and the latest news of an old range', async () => {
    const stockNews = vi.fn((_symbol: string, from: number) => Promise.resolve({ items: [headline(2, from + DAY_MS, 'Apple beats estimates')], since: from }));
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
    expect(screen.news).toMatchObject({ available: true, to: DESK_CLOCK.format(old.to), latest: [{ headline: 'Apple beats estimates' }] });
    const context = screenContext(screen);
    expect(context).toContain('extended hours (pre-market, after-hours and night included)');
    expect(context).toContain('Latest since:');
  });
});
