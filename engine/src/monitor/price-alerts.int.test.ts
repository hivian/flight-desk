import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { PriceAlert, Quote } from '../../../shared/schemas.ts';
import { FakeGateway } from '../broker/fake-gateway.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { releaseIfUnused } from '../watchlist/following.ts';
import type { Alert } from './alerts.ts';
import { mailPriceAlerts, priceAlertMessage, REARM_MS, tellPriceAlerts } from './price-alerts.ts';

const AIR = { symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' } as const;
const quote = (last: number, symbol = 'AIR'): Quote => ({ symbol, last, previousClose: null, session: 'regular' });
const MINUTE = 60_000;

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
    expect(priceAlerts.change(above.id, 160, 150)).toBe(false);
    expect(priceAlerts.remove(above.id)).toBe(false);
    // Moved above the price, it waits for a rise instead.
    expect(priceAlerts.change(below.id, 158, 150)).toBe(true);
    expect(priceAlerts.reachedBy(quote(144), 13)).toEqual([]);
    expect(priceAlerts.waiting()).toMatchObject([{ id: below.id, price: 158, direction: 'above' }]);
    expect(priceAlerts.followed()).toEqual([AIR]);
    expect(priceAlerts.remove(below.id)).toBe(true);
    expect(priceAlerts.followed()).toEqual([]);
  });

  it('triggers an alert set to repeat at each crossing, back and forth, once in its pause, each crossing told', () => {
    const { priceAlerts } = deskOf();
    const alert = priceAlerts.add(AIR, 155, 150, 1);
    expect(priceAlerts.change(alert.id, 155, 150, { repeat: true })).toBe(true);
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
    priceAlerts.change(alert.id, 155, 150, { repeat: false });
    expect(priceAlerts.reachedBy(quote(156), 1_000 + 2 * REARM_MS)).toMatchObject([{ id: alert.id }]);
    expect(priceAlerts.waiting()).toEqual([]);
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
