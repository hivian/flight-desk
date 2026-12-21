import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { Bar, ChartSession, PriceAlert, Quote } from '../../../shared/schemas.ts';
import { FakeGateway } from '../testing/fake-gateway.ts';
import { tradingHours } from '../broker/trading-hours.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { releaseIfUnused } from '../watchlist/following.ts';
import type { Alert } from './alerts.ts';
import { createCloseWatch, mailPriceAlerts, priceAlertMessage, REARM_MS, tellPriceAlerts } from './price-alerts.ts';

const AIR = { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' } as const;
const quote = (last: number, symbol = 'AIR'): Quote => ({ symbol, last, previousClose: null, session: 'regular' });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Monday 14 Dec. 2026, midnight UTC.
const MONDAY = Date.UTC(2026, 11, 14);
const bar = (time: number, close: number, high = close): Bar => ({ time, open: close, high, low: close, close, volume: 0 });
// The broker as the close watch reads it: the bars a test sets, each read counted with the session it asked.
function brokerOf(hours: ReturnType<typeof tradingHours> = null) {
  const broker = { bars: [] as Bar[], reads: [] as ChartSession[] };
  const gateway = {
    bars: async (_symbol: string, _unit: string, _to?: number, session: ChartSession = 'regular') => (broker.reads.push(session), broker.bars),
    tradingHours: () => hours,
  };
  return { broker, gateway };
}

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});
const deskOf = () => createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);

describe('price alerts', () => {
  it('waits for the price to reach the alert from the side it was set on, and triggers each once', () => {
    const { priceAlerts } = deskOf();
    // Above the last price: reached going up; below: going down.
    const above = priceAlerts.add(AIR, 155, 150, 1);
    const below = priceAlerts.add(AIR, 145, 150, 2);
    expect([above.direction, below.direction]).toEqual(['above', 'below']);
    expect(priceAlerts.reachedBy(quote(154.9), 10)).toEqual([]);
    expect(priceAlerts.reachedBy(quote(155, 'TTE'), 10)).toEqual([]);
    expect(priceAlerts.reachedBy(quote(155.2), 11)).toEqual([{ ...above, triggeredAt: 11, triggeredPrice: 155.2 }]);
    // Once triggered, never again, and no longer waiting.
    expect(priceAlerts.reachedBy(quote(156), 12)).toEqual([]);
    expect(priceAlerts.waiting().map((a) => a.id)).toEqual([below.id]);
    expect(priceAlerts.change(above.id, 160, 150, 12)).toBe(false);
    expect(priceAlerts.remove(above.id)).toBe(false);
    // Moved above the price, it waits for a rise instead.
    expect(priceAlerts.change(below.id, 158, 150, 12)).toBe(true);
    expect(priceAlerts.reachedBy(quote(144), 13)).toEqual([]);
    expect(priceAlerts.waiting()).toMatchObject([{ id: below.id, price: 158, direction: 'above' }]);
    expect(priceAlerts.followed()).toEqual([AIR]);
    expect(priceAlerts.remove(below.id)).toBe(true);
    expect(priceAlerts.followed()).toEqual([]);
  });

  it('triggers an alert set to repeat at each crossing, back and forth, once in its pause, each crossing told', () => {
    const { priceAlerts } = deskOf();
    const alert = priceAlerts.add(AIR, 155, 150, 1);
    expect(priceAlerts.change(alert.id, 155, 150, 1, { repeat: true })).toBe(true);
    const [up] = priceAlerts.reachedBy(quote(155.5), 1_000);
    expect(up).toMatchObject({ price: 155, direction: 'above', triggeredAt: 1_000, triggeredPrice: 155.5, repeat: false });
    expect(up!.id).not.toBe(alert.id);
    // Still on the chart, now waiting for the price to come back down.
    expect(priceAlerts.waiting()).toMatchObject([{ id: alert.id, direction: 'below', repeat: true, triggeredAt: null }]);
    // Within its pause, a crossing back is not told; after it, it is.
    expect(priceAlerts.reachedBy(quote(154), 1_000 + REARM_MS - 1)).toEqual([]);
    expect(priceAlerts.reachedBy(quote(154), 1_000 + REARM_MS)).toMatchObject([{ direction: 'below', triggeredPrice: 154 }]);
    expect(priceAlerts.waiting()).toMatchObject([{ id: alert.id, direction: 'above' }]);
    // A message to Hermes for each crossing.
    expect(priceAlerts.untold(0).map((a) => a.triggeredPrice)).toEqual([155.5, 154]);
    // Set back to once: the next crossing is its last.
    priceAlerts.change(alert.id, 155, 150, 1_000 + REARM_MS, { repeat: false });
    expect(priceAlerts.reachedBy(quote(156), 1_000 + 2 * REARM_MS)).toMatchObject([{ id: alert.id }]);
    expect(priceAlerts.waiting()).toEqual([]);
  });

  it('waits for a bar of its unit to close beyond the level: a wick through it, a quote or a bar closed before it is not enough', async () => {
    const { priceAlerts } = deskOf();
    const { broker, gateway } = brokerOf();
    const watch = createCloseWatch(priceAlerts, gateway);
    const set = MONDAY + 10 * HOUR + 20 * MINUTE;
    const close = priceAlerts.add(AIR, 155, 150, set, '1h');
    const touch = priceAlerts.add(AIR, 155, 150, set);
    expect(close).toMatchObject({ direction: 'above', closeUnit: '1h' });
    // Closed above before the alert was set: not judged. The bar under way, through the level on a wick.
    broker.bars = [bar(MONDAY + 9 * HOUR, 160), bar(MONDAY + 10 * HOUR, 156, 156)];
    expect(await watch(set)).toEqual([]);
    // A quote at the level reaches the touch alert alone.
    expect(priceAlerts.reachedBy(quote(156), set + MINUTE)).toMatchObject([{ id: touch.id, closeUnit: null }]);
    // Nothing asked of the broker before the bar under way may have closed.
    expect(await watch(MONDAY + 10 * HOUR + 59 * MINUTE)).toEqual([]);
    expect(broker.reads).toHaveLength(1);
    // Back under the level by its close: the wick is not a close beyond.
    broker.bars = [bar(MONDAY + 9 * HOUR, 160), bar(MONDAY + 10 * HOUR, 154, 156), bar(MONDAY + 11 * HOUR, 155.5)];
    expect(await watch(MONDAY + 11 * HOUR)).toEqual([]);
    // The next one closes above it: triggered at its close, once.
    expect(await watch(MONDAY + 12 * HOUR)).toMatchObject([{ id: close.id, triggeredAt: MONDAY + 12 * HOUR, triggeredPrice: 155.5, closeUnit: '1h' }]);
    expect(priceAlerts.waiting()).toEqual([]);
    expect(priceAlertMessage(priceAlerts.untold(0).find((a) => a.id === close.id)!).message.replace(/[\u00a0\u202f]/g, ' ')).toBe('**AIR : alerte 155,00 € déclenchée**\nClôture 1 h à 155,50 € (13:00).');
    expect(broker.reads).toEqual(['regular', 'regular', 'regular']);
  });

  it('closes a daily bar at the regular session\'s end, a while after the bell, whatever the extended hours do', async () => {
    const { priceAlerts } = deskOf();
    const nyse = tradingHours('20261214:0930-20261214:1600;20261215:0930-20261215:1600', 'America/New_York');
    const { broker, gateway } = brokerOf(nyse);
    const watch = createCloseWatch(priceAlerts, gateway);
    const bell = MONDAY + 21 * HOUR;
    const alert = priceAlerts.add(AIR, 155, 150, MONDAY + 15 * HOUR, '1D');
    // The session's bars only, read as such: the day under way at 154.
    broker.bars = [bar(MONDAY - DAY, 150), bar(MONDAY, 154)];
    expect(await watch(MONDAY + 20 * HOUR)).toEqual([]);
    // After the bell, a quote of the after-hours above the level: neither a close nor a touch for this alert.
    expect(priceAlerts.reachedBy({ ...quote(157), session: 'post' }, bell + MINUTE)).toEqual([]);
    expect(await watch(bell + 5 * MINUTE)).toEqual([]);
    expect(await watch(bell + 11 * MINUTE)).toEqual([]);
    expect(broker.reads.every((session) => session === 'regular')).toBe(true);
    // Set after the bell, an alert the day's close is above: that close was before it.
    const late = priceAlerts.add(AIR, 153.5, 153, bell + HOUR, '1D');
    expect(await watch(bell + 2 * HOUR)).toEqual([]);
    // Tuesday's session closes above both, as its bell rings and the auction's wait is over: not at midnight.
    broker.bars = [bar(MONDAY - DAY, 150), bar(MONDAY, 154), bar(MONDAY + DAY, 155.2)];
    expect(await watch(bell + DAY)).toEqual([]);
    expect((await watch(bell + DAY + 11 * MINUTE)).map((a) => a.id).sort()).toEqual([alert.id, late.id].sort());
  });

  it('triggers a close alert set to repeat at each close beyond, back and forth, each bar judged once', async () => {
    const { priceAlerts } = deskOf();
    const { broker, gateway } = brokerOf();
    const watch = createCloseWatch(priceAlerts, gateway);
    const alert = priceAlerts.add(AIR, 155, 150, MONDAY + 9 * HOUR, '15m');
    priceAlerts.change(alert.id, 155, 150, MONDAY + 9 * HOUR, { repeat: true });
    const QUARTER = 15 * MINUTE;
    const closes = [155.5, 155.2, 154.5, 154.8, 155.1];
    const told: number[] = [];
    for (let i = 1; i <= closes.length; i++) {
      broker.bars = closes.slice(0, i).map((each, j) => bar(MONDAY + 9 * HOUR + j * QUARTER, each));
      for (const reached of await watch(MONDAY + 9 * HOUR + i * QUARTER)) told.push(reached.triggeredPrice!);
    }
    // Up through it, back down through it, up again; the closes on the side it waits from are not crossings.
    expect(told).toEqual([155.5, 154.5, 155.1]);
    expect(priceAlerts.waiting()).toMatchObject([{ id: alert.id, direction: 'below', repeat: true, closeUnit: '15m' }]);
    expect(priceAlerts.untold(0).map((a) => a.closeUnit)).toEqual(['15m', '15m', '15m']);
  });

  it('tells Hermes each alert reached, once, tries again after a failure, and leaves the older ones', async () => {
    const { priceAlerts, alertLog } = deskOf();
    const alert = priceAlerts.add(AIR, 155, 150, 1);
    const [reached] = priceAlerts.reachedBy(quote(155.25), Date.UTC(2026, 10, 13, 14, 32));
    expect(priceAlertMessage(reached!).message.replace(/[\u00a0\u202f]/g, ' ')).toBe('**AIR : alerte 155,00 € déclenchée**\nCours 155,25 € à 15:32.');
    // The note, under it.
    expect(priceAlertMessage({ ...reached!, note: 'Cassure du range' }).message.split('\n').at(-1)).toBe('Cassure du range');
    const sent: Alert[] = [];
    let down = true;
    const notify = async (message: Alert) => {
      if (down) throw new Error('Hermes a répondu 502');
      sent.push(message);
    };
    const at = reached!.triggeredAt!;
    await tellPriceAlerts(priceAlerts, notify, alertLog, at, at - MINUTE);
    expect(priceAlerts.untold(0)).toHaveLength(1);
    down = false;
    // Within the few minutes after a failure, not tried again; after them, sent.
    await tellPriceAlerts(priceAlerts, notify, alertLog, at + MINUTE, at - MINUTE);
    expect(sent).toEqual([]);
    await tellPriceAlerts(priceAlerts, notify, alertLog, at + 6 * MINUTE, at - MINUTE);
    expect(sent.map((m) => m.key)).toEqual([`price-alert:${alert.id}`]);
    await tellPriceAlerts(priceAlerts, notify, alertLog, at + 12 * MINUTE, at - MINUTE);
    expect(sent).toHaveLength(1);
    expect(priceAlerts.untold(0)).toEqual([]);
    // One reached before the window is not sent late.
    priceAlerts.add(AIR, 160, 150, 2);
    priceAlerts.reachedBy(quote(161), at);
    await tellPriceAlerts(priceAlerts, notify, alertLog, at + 20 * MINUTE, at + MINUTE);
    expect(sent).toHaveLength(1);
  });

  it('mails each alert reached once, apart from what Hermes was told', async () => {
    const { priceAlerts, alertLog } = deskOf();
    priceAlerts.add(AIR, 155, 150, 1);
    const [reached] = priceAlerts.reachedBy(quote(155.25), 100 * MINUTE);
    const mailed: Alert[] = [];
    const told: Alert[] = [];
    await tellPriceAlerts(priceAlerts, async (alert) => void told.push(alert), alertLog, 100 * MINUTE, 99 * MINUTE);
    await mailPriceAlerts(priceAlerts, async (alert) => void mailed.push(alert), alertLog, 100 * MINUTE, 99 * MINUTE);
    await mailPriceAlerts(priceAlerts, async (alert) => void mailed.push(alert), alertLog, 101 * MINUTE, 99 * MINUTE);
    expect(mailed.map((alert) => alert.key)).toEqual([`mail:price-alert:${reached!.id}`]);
    expect(told).toHaveLength(1);
    // What the trader received: the alert once, not its copy by mail.
    expect(alertLog.deliveredSince(0)).toHaveLength(1);
  });

  it('poses, moves and removes an alert through the routes, on a followed stock only, which stays followed', async () => {
    const desk = deskOf();
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    const unfollowed = await app.inject({ method: 'POST', url: API.priceAlerts, payload: { symbol: 'NOPE', price: 10, lastPrice: 9 } });
    expect(unfollowed.statusCode).toBe(409);
    expect(unfollowed.json().error).toMatch(/NOPE n'est pas suivie/);
    expect((await app.inject({ method: 'POST', url: API.priceAlerts, payload: { symbol: 'AIR', price: -1, lastPrice: 150 } })).statusCode).toBe(400);
    const posed = await app.inject({ method: 'POST', url: API.priceAlerts, payload: { symbol: 'AIR', price: 140, lastPrice: 150 } });
    expect(posed.statusCode).toBe(201);
    const alert = posed.json<PriceAlert>();
    expect(alert).toMatchObject({ symbol: 'AIR', currency: 'EUR', price: 140, direction: 'below', triggeredAt: null });
    const change = (payload: object) => app.inject({ method: 'PATCH', url: `${API.priceAlerts}/${alert.id}`, payload });
    expect((await change({ price: 165, lastPrice: 150, note: '  Cassure du range ' })).statusCode).toBe(204);
    expect((await app.inject(API.priceAlerts)).json()).toMatchObject([{ id: alert.id, price: 165, direction: 'above', note: 'Cassure du range' }]);
    // Dragged, its note stays; an empty one takes it off; a long one is refused.
    await change({ price: 166, lastPrice: 150 });
    expect((await app.inject(API.priceAlerts)).json()).toMatchObject([{ price: 166, note: 'Cassure du range' }]);
    await change({ price: 166, lastPrice: 150, note: ' ', repeat: true });
    expect((await app.inject(API.priceAlerts)).json()).toMatchObject([{ note: null, repeat: true }]);
    expect((await change({ price: 166, lastPrice: 150, note: 'x'.repeat(201) })).json().error).toBe('Message : 200 caractères maximum.');
    // On a bar's close, then back to a touch; left out, the unit stays; a week has no close to wait for.
    await change({ price: 166, lastPrice: 150, closeUnit: '4h' });
    await change({ price: 167, lastPrice: 150 });
    expect((await app.inject(API.priceAlerts)).json()).toMatchObject([{ price: 167, closeUnit: '4h' }]);
    await change({ price: 167, lastPrice: 150, closeUnit: null });
    expect((await app.inject(API.priceAlerts)).json()).toMatchObject([{ closeUnit: null }]);
    expect((await change({ price: 167, lastPrice: 150, closeUnit: '1W' })).statusCode).toBe(400);
    const onClose = await app.inject({ method: 'POST', url: API.priceAlerts, payload: { symbol: 'AIR', price: 170, lastPrice: 150, closeUnit: '1D' } });
    expect(onClose.json()).toMatchObject({ price: 170, closeUnit: '1D' });
    expect((await app.inject({ method: 'DELETE', url: `${API.priceAlerts}/${onClose.json<PriceAlert>().id}` })).statusCode).toBe(204);
    // Out of every list, AIR stays followed while its alert waits.
    const kept = (symbol: string) => desk.priceAlerts.waitingOn(symbol);
    releaseIfUnused(desk.gateway, kept, 'TTE');
    expect(desk.gateway.instruments().some((i) => i.symbol === 'TTE')).toBe(false);
    releaseIfUnused(desk.gateway, kept, 'AIR');
    expect(desk.gateway.instruments().some((i) => i.symbol === 'AIR')).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `${API.priceAlerts}/${alert.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `${API.priceAlerts}/${alert.id}` })).json().error).toMatch(/Alerte introuvable/);
    expect((await app.inject(API.priceAlerts)).json()).toEqual([]);
  });
});
