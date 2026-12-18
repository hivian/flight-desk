import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { FakeGateway } from '../broker/fake-gateway.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { createSwitchableNews, type NewsFeed } from '../news/news-feed.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { createDataKeys } from './data-keys.ts';

const ALPACA = { key: 'PKTESTKEY0001', secret: 'secretsecret0001' };
const EULERPOOL = 'eulerpool-key-0001';
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'data-keys-')), 'data-keys.json');
// A news feed that connects nowhere: live as soon as it is made, closed when made again.
const feedOf = (key: string, closed: string[]) =>
  ({ state: () => ({ state: 'live', problem: null, items: [] }), refill: async () => undefined, watch: () => () => true, close: () => closed.push(key) }) as unknown as NewsFeed;

function desk({ env = { alpaca: null, eulerpool: null } }: { env?: Parameters<typeof createDataKeys>[1] } = {}) {
  const file = fileIn();
  const keys = createDataKeys(file, env);
  const closed: string[] = [];
  const made = vi.fn(() => {
    const alpaca = keys.alpaca();
    return alpaca && feedOf(alpaca.key, closed);
  });
  const news = createSwitchableNews(made);
  const app = buildServer({
    ...createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { fundamentalsReady: () => keys.eulerpool() !== null }),
    allowedHosts: new Set(['localhost']),
    logger: false,
    news,
    dataSources: { keys, remakeNews: news.remake },
  });
  return { app, file, keys, made, closed };
}

describe('the optional data sources given in the page', () => {
  it('start off, take their keys at once, and never send them back', async () => {
    const { app, file, made } = desk();
    expect((await app.inject(API.dataSettings)).json()).toEqual({
      news: { configured: false, fromEnv: false, state: 'off', problem: null },
      fundamentals: { configured: false, fromEnv: false },
    });
    const answer = await app.inject({ method: 'PUT', url: API.dataSettings, payload: { alpaca: ALPACA, eulerpool: EULERPOOL } });
    expect(answer.json()).toEqual({ news: { configured: true, fromEnv: false, state: 'live', problem: null }, fundamentals: { configured: true, fromEnv: false } });
    expect(answer.body).not.toContain(ALPACA.secret);
    expect(answer.body).not.toContain(EULERPOOL);
    // The news feed made again from the new keys, without a restart.
    expect(made).toHaveBeenCalledTimes(2);
    // Kept for the next start, readable by the owner alone.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ alpaca: ALPACA, eulerpool: EULERPOOL });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await app.close();
  });

  it('takes a source off, refuses a key that is not one, and leaves a key of .env to .env', async () => {
    const { app, closed, keys } = desk({ env: { alpaca: { key: 'PKFROMENV0001', secret: 'fromenvsecret01' }, eulerpool: null } });
    expect((await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: 'clé avec espaces' } })).statusCode).toBe(400);
    await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: EULERPOOL } });
    expect(keys.eulerpool()).toBe(EULERPOOL);
    const off = await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: null, alpaca: null } });
    expect(off.json()).toEqual({ news: { configured: true, fromEnv: true, state: 'live', problem: null }, fundamentals: { configured: false, fromEnv: false } });
    // .env's Alpaca keys stay: the feed is not made again.
    expect(closed).toEqual([]);
    expect(keys.alpaca()?.key).toBe('PKFROMENV0001');
    await app.close();
  });

  it('refuses a fundamental analysis without Eulerpool’s key, and asks Hermes once it is given', async () => {
    const { app } = desk();
    const ask = { symbol: 'AAPL', period: '1D', kind: 'fundamental', question: '', indicators: [], visible: null };
    const refused = await app.inject({ method: 'POST', url: API.analyses, payload: ask });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/clé Eulerpool.*Réglages › Données/);
    await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: EULERPOOL } });
    // Past the key, the next step's own refusal: no route to Hermes in this test.
    expect((await app.inject({ method: 'POST', url: API.analyses, payload: ask })).json().error).toMatch(/route d’analyse/);
    await app.close();
  });
});
