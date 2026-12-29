import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { alertKind, wants } from '../../../shared/notices.ts';
import type { Account } from '../../../shared/schemas.ts';
import { DEFAULT_LIMIT_CONFIG } from '../trading/limit-store.ts';
import { openDatabase } from '../db/database.ts';
import { createAlertLog } from './alert-log.ts';
import type { Alert } from './alerts.ts';
import { hermesNotifier } from './hermes.ts';
import { mailNotifier } from './mail.ts';
import { CHANNEL_PREFIX, createMonitor, deliver } from './monitor.ts';
import { webhookNotifier } from './webhook.ts';

const HOUR_MS = 60 * 60_000;
// A Tuesday morning, local time.
const TUESDAY = new Date(2026, 10, 3, 10, 0).getTime();

const account = (overrides: Partial<Account> = {}): Account => ({
  mode: 'paper',
  connected: true,
  baseCurrency: 'EUR',
  nav: 15_000,
  grossPositionValue: 0,
  dayPnl: 0,
  openRiskPct: 0,
  marginCushion: 0.45,
  fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 },
  positions: [{ symbol: 'DE', currency: 'USD', qty: 31, avgCost: 578, marketPrice: 667, tracked: true }],
  orders: [],
  tradesToday: 0,
  observation: null,
  ...overrides,
});

function monitorAt(start: number) {
  let clock = start;
  let current = account();
  const delivered: Alert[] = [];
  const check = createMonitor({
    read: () => ({ account: current, limits: DEFAULT_LIMIT_CONFIG.limits }),
    channels: () => [{ prefix: '', notify: async (alert) => void delivered.push(alert) }],
    log: createAlertLog(openDatabase(':memory:')),
    now: () => clock,
  });
  return {
    check,
    delivered,
    advance: (ms: number) => (clock += ms),
    set: (next: Account) => (current = next),
  };
}

describe('monitor', () => {
  it('sends an alert once, and reminds of it a day later if it still holds', async () => {
    const monitor = monitorAt(TUESDAY);
    monitor.set(account({ marginCushion: 0.18 }));
    await monitor.check();
    monitor.advance(HOUR_MS);
    await monitor.check();
    expect(monitor.delivered.map((a) => a.key)).toEqual(['margin-low']);

    monitor.advance(24 * HOUR_MS);
    await monitor.check();
    expect(monitor.delivered.map((a) => a.key)).toEqual(['margin-low', 'margin-low']);
  });

  it('shows each alert on the page, sends it to the webhook and mail, and tries again on the one channel that failed', async () => {
    const log = createAlertLog(openDatabase(':memory:'));
    const page: Alert[] = [];
    let webhookDown = true;
    const monitor = createMonitor({
      read: () => ({ account: account({ marginCushion: 0.18 }), limits: DEFAULT_LIMIT_CONFIG.limits }),
      channels: () => [
        { prefix: CHANNEL_PREFIX.page, notify: async (alert) => void page.push(alert) },
        {
          prefix: CHANNEL_PREFIX.webhook,
          notify: async () => {
            if (webhookDown) throw new Error('The webhook answered 502');
          },
        },
        { prefix: CHANNEL_PREFIX.mail, notify: async () => undefined },
      ],
      log,
      now: () => TUESDAY + (webhookDown ? 0 : 10 * 60_000),
    });
    expect((await monitor()).map((a) => a.key)).toEqual(['margin-low', 'mail:margin-low']);
    expect(log.lastDelivered('webhook:margin-low')).toBeNull();
    webhookDown = false;
    expect((await monitor()).map((a) => a.key)).toEqual(['webhook:margin-low']);
    expect(page).toHaveLength(1);
    // What the trader received, once, whatever the channels.
    expect(log.deliveredSince(0).map((a) => a.message)).toHaveLength(1);
  });

  it('leaves out of a channel the alerts the trader does not take there, sent once he does', async () => {
    const log = createAlertLog(openDatabase(':memory:'));
    let taken = false;
    const monitor = createMonitor({
      read: () => ({ account: account({ marginCushion: 0.18 }), limits: DEFAULT_LIMIT_CONFIG.limits }),
      channels: () => [{ prefix: CHANNEL_PREFIX.page, notify: async () => undefined }, { prefix: CHANNEL_PREFIX.webhook, notify: async () => undefined, wanted: () => taken }],
      log,
      now: () => TUESDAY,
    });
    expect((await monitor()).map((a) => a.key)).toEqual(['margin-low']);
    taken = true;
    expect((await monitor()).map((a) => a.key)).toEqual(['webhook:margin-low']);
  });

  it.each([
    ['the margin cushion alone', { webhook: ['account'], mail: ['account'], dayLoss: [] }, ['Low margin cushion'], ['Low margin cushion']],
    ['the day loss alone', { webhook: [], mail: [], dayLoss: ['webhook', 'mail'] }, ['Day loss reached'], ['Day loss reached']],
    ['one on each', { webhook: ['account'], mail: [], dayLoss: ['mail'] }, ['Low margin cushion'], ['Day loss reached']],
  ])('sends %s to the webhook and by mail, as ticked', async (_, pref, toWebhook, toMail) => {
    const [posted, mailed]: [string[], string[]] = [[], []];
    const chat = (async (_url: string, init: RequestInit) => {
      posted.push((JSON.parse(init.body as string) as { text: string }).text.split('\n')[0]!);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const transport = { sendMail: async ({ subject }: { subject: string }) => void mailed.push(subject) } as unknown as Parameters<typeof mailNotifier>[1];
    const mail = { host: 'smtp.example.com', port: 587, user: 'ada', password: 'x', from: 'ada@example.com', to: 'ada@example.org' };
    const wanted = (place: 'webhook' | 'mail') => (alert: Alert) => wants(pref, place, alertKind(alert));
    await createMonitor({
      read: () => ({ account: account({ marginCushion: 0.18, dayPnl: -600 }), limits: DEFAULT_LIMIT_CONFIG.limits }),
      channels: () => [
        { prefix: CHANNEL_PREFIX.webhook, notify: webhookNotifier('https://chat.example.org/x', chat), wanted: wanted('webhook') },
        { prefix: CHANNEL_PREFIX.mail, notify: mailNotifier(mail, transport), wanted: wanted('mail') },
      ],
      log: createAlertLog(openDatabase(':memory:')),
      now: () => TUESDAY,
    })();
    expect([posted, mailed]).toEqual([toWebhook, toMail]);
  });
});

describe('hermesNotifier', () => {
  it('signs the body with the route secret and its timestamp, and fails on a refused delivery', async () => {
    const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
    let status = 200;
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        received.push({ headers: request.headers, body });
        response.writeHead(status).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const notify = hermesNotifier({ url: `http://127.0.0.1:${port}/webhooks/flight-desk`, secret: 'route-secret' }, () => 1_793_700_000_000);

    await notify({ key: 'no-stop:DE:long', message: 'DE: 31 shares bought without a stop.' });
    const [{ headers, body }] = received as [(typeof received)[number]];
    expect(JSON.parse(body)).toEqual({ message: 'DE: 31 shares bought without a stop.' });
    expect(headers['x-webhook-timestamp']).toBe('1793700000');
    expect(headers['x-webhook-signature-v2']).toBe(createHmac('sha256', 'route-secret').update(`1793700000.${body}`).digest('hex'));
    // A reminder a day later carries another key, so Hermes does not drop it as a duplicate.
    expect(headers['x-request-id']).toBe('no-stop:DE:long:1793700000');

    status = 502;
    await expect(notify({ key: 'k', message: 'm' })).rejects.toThrow('Hermes answered 502');
    server.close();
  });
});

describe('deliver', () => {
  it('waits a few minutes after a failed send instead of trying at every pass', async () => {
    const log = createAlertLog(openDatabase(':memory:'));
    const alert: Alert = { key: 'review:t-1', message: 'Closed trade to sort: t-1.' };
    let fail = true;
    const tries: number[] = [];
    const notify = async () => {
      tries.push(tries.length);
      if (fail) throw new Error('Hermes answered 502');
    };
    await deliver([alert], notify, log, TUESDAY, HOUR_MS);
    await deliver([alert], notify, log, TUESDAY + 60_000, HOUR_MS);
    expect(tries).toHaveLength(1);
    fail = false;
    expect(await deliver([alert], notify, log, TUESDAY + 6 * 60_000, HOUR_MS)).toEqual([alert]);
    expect(await deliver([alert], notify, log, TUESDAY + 30 * 60_000, HOUR_MS)).toEqual([]);
    expect(await deliver([alert], notify, log, TUESDAY + 7 * 60_000 + HOUR_MS, HOUR_MS)).toEqual([alert]);
  });
});
