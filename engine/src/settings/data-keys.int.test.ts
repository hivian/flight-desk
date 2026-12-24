import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { checkAlpacaKeys } from '../broker/alpaca-market.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { createSwitchableNews, type NewsFeed } from '../news/news-feed.ts';
import { checkEulerpoolKey } from '../fundamentals/eulerpool.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { createDataKeys } from './data-keys.ts';

const ALPACA = { key: 'PKTESTKEY0001', secret: 'secretsecret0001' };
const EULERPOOL = 'eulerpool-key-0001';
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'data-keys-')), 'data-keys.json');
// A news feed that connects nowhere: live as soon as it is made, closed when made again.
const feedOf = (key: string, closed: string[]) =>
  ({ state: () => ({ state: 'live', problem: null, items: [] }), refill: async () => undefined, watch: () => () => true, close: () => closed.push(key) }) as unknown as NewsFeed;

function desk({ env = { alpaca: null, eulerpool: null }, alpacaAnswers, eulerpoolAnswers }: { env?: Parameters<typeof createDataKeys>[1]; alpacaAnswers?: (url: string, headers: Record<string, string>) => Response; eulerpoolAnswers?: () => Response } = {}) {
  const file = fileIn();
  const keys = createDataKeys(file, env);
  const closed: string[] = [];
  const made = vi.fn(() => {
    const alpaca = keys.alpaca();
    return alpaca && feedOf(alpaca.key, closed);
  });
  const news = createSwitchableNews(made);
  const app = buildServer({
    ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { fundamentalsReady: () => keys.eulerpool() !== null }),
    allowedHosts: new Set(['localhost']),
    logger: false,
    news,
    dataSources: {
      keys,
      remakeNews: news.remake,
      ...(eulerpoolAnswers && { checkEulerpool: (key: string) => checkEulerpoolKey(key, async () => eulerpoolAnswers()) }),
      ...(alpacaAnswers && { checkAlpaca: (given: { key: string; secret: string }) => checkAlpacaKeys(given, async (url, init) => alpacaAnswers((url as URL).href, init?.headers as Record<string, string>)) }),
    },
  });
  return { app, file, keys, made, closed };
}

describe('the optional data sources given in the page', () => {
  it('start off, take their keys at once, and never send them back', async () => {
    const { app, file, made } = desk();
    expect((await app.inject(API.dataSettings)).json()).toEqual({
      news: { configured: false, state: 'off', problem: null },
      fundamentals: { configured: false },
    });
    const answer = await app.inject({ method: 'PUT', url: API.dataSettings, payload: { alpaca: ALPACA, eulerpool: EULERPOOL } });
    expect(answer.json()).toEqual({ news: { configured: true, state: 'live', problem: null }, fundamentals: { configured: true } });
    expect(answer.body).not.toContain(ALPACA.secret);
    expect(answer.body).not.toContain(EULERPOOL);
    // The news feed made again from the new keys, without a restart.
    expect(made).toHaveBeenCalledTimes(2);
    // Kept for the next start, readable by the owner alone.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ alpaca: ALPACA, eulerpool: EULERPOOL });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await app.close();
  });

  it('tries Eulerpool\'s key on it before keeping it, and keeps none it refuses', async () => {
    let status = 403;
    const { app, keys } = desk({ eulerpoolAnswers: () => new Response('{}', { status }) });
    const give = () => app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: EULERPOOL } });
    const refused = await give();
    expect([refused.statusCode, refused.json().error, keys.eulerpool()]).toEqual([422, 'Eulerpool refuses this key: check that it is copied whole.', null]);
    status = 429;
    expect((await give()).json().error).toBe('Eulerpool answered 429: key not checked, try again.');
    status = 200;
    expect((await give()).statusCode).toBe(200);
    expect(keys.eulerpool()).toBe(EULERPOOL);
    await app.close();
  });

  it('tries Alpaca\'s keys on its market data before keeping them, and keeps none it refuses', async () => {
    const asked: string[] = [];
    const { app, keys } = desk({
      alpacaAnswers: (url, headers) => {
        asked.push(url);
        return new Response('{}', { status: headers['APCA-API-SECRET-KEY'] === ALPACA.secret ? 200 : 401 });
      },
    });
    const refused = await app.inject({ method: 'PUT', url: API.dataSettings, payload: { alpaca: { key: ALPACA.key, secret: 'wrongwrongwrong1' } } });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual({ error: 'Alpaca refuses these keys: check the Key ID and the Secret Key.' });
    expect(refused.body).not.toContain('wrongwrongwrong1');
    expect(keys.alpaca()).toBeNull();
    const taken = await app.inject({ method: 'PUT', url: API.dataSettings, payload: { alpaca: ALPACA } });
    expect(taken.json()).toMatchObject({ news: { configured: true } });
    expect(keys.alpaca()).toEqual(ALPACA);
    // A snapshot of the market data each time, nothing that trades.
    expect(asked).toEqual(Array(2).fill('https://data.alpaca.markets/v2/stocks/snapshots?symbols=SPY&feed=delayed_sip'));
    await app.close();
  });

  it('takes a key of .env into the page once, and takes a source off, refusing a key that is not one', async () => {
    const env = { alpaca: { key: 'PKFROMENV0001', secret: 'fromenvsecret01' }, eulerpool: null };
    const { app, file, closed, keys } = desk({ env });
    expect(keys.imported).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ alpaca: env.alpaca, eulerpool: null });
    expect((await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: 'key with spaces' } })).statusCode).toBe(400);
    await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: EULERPOOL } });
    expect(keys.eulerpool()).toBe(EULERPOOL);
    // Changed in the page like any key, .env's included.
    await app.inject({ method: 'PUT', url: API.dataSettings, payload: { alpaca: ALPACA } });
    expect(keys.alpaca()).toEqual(ALPACA);
    expect(closed).toEqual(['PKFROMENV0001']);
    // The next start finds a key for each source: .env is not read again.
    const again = createDataKeys(file, env);
    expect(again.imported).toBe(false);
    expect(again.alpaca()).toEqual(ALPACA);
    const off = await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: null, alpaca: null } });
    expect(off.json()).toEqual({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } });
    expect(keys.alpaca()).toBeNull();
    await app.close();
  });

  it('refuses a fundamental analysis without Eulerpool’s key, and asks Hermes once it is given', async () => {
    const { app } = desk();
    const ask = { symbol: 'AAPL', period: '1D', kind: 'fundamental', question: '', indicators: [], visible: null };
    const refused = await app.inject({ method: 'POST', url: API.analyses, payload: ask });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/Eulerpool key.*Settings › Data/);
    await app.inject({ method: 'PUT', url: API.dataSettings, payload: { eulerpool: EULERPOOL } });
    // Past the key, the next step's own refusal: no route to Hermes in this test.
    expect((await app.inject({ method: 'POST', url: API.analyses, payload: ask })).json().error).toMatch(/Hermes cannot answer yet: add the analysis webhook in Settings › Hermes\./);
    await app.close();
  });
});
