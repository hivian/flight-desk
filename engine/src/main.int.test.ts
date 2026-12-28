import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer as createChat, type Server } from 'node:https';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { API, MCP_PATH } from '../../shared/api.ts';
import type { Bar, Instrument, PriceAlert, SessionState } from '../../shared/schemas.ts';
import { startFakeAlpaca, type FakeAlpaca } from './testing/fake-alpaca.ts';

// The engine as the service starts it (node engine/src/main.ts), in a folder of its own, no IB Gateway answering: what
// its wiring opens and serves, from outside, as the page sees it.
const PORT = 30_000 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const KEYS = ['DESK_BROKER', 'ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY', 'ALPACA_MARKET_URL', 'EULERPOOL_API_KEY', 'IBKR_HOST', 'IBKR_PORT', 'IBKR_LIVE_HOST', 'IBKR_LIVE_PORT'];
// Paper waits this long for a gateway that may be starting, then the start goes on.
const START_MS = 40_000;

let engine: ChildProcess | null = null;
let alpaca: FakeAlpaca | null = null;
let chat: Server | null = null;
let dir = '';
afterEach(async () => {
  // Gone for good: still answering on the same port, it would be taken for the next test's.
  if (engine?.kill()) await once(engine, 'exit');
  engine = null;
  await alpaca?.close();
  alpaca = null;
  chat?.close();
  chat = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// A port nothing listens on: the gateways' here.
const closedPort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

const start = async (env: Record<string, string> = {}) => {
  dir = mkdtempSync(join(tmpdir(), 'desk-engine-'));
  const kept = Object.fromEntries(Object.entries(process.env).filter(([key]) => !KEYS.includes(key)));
  const gateway = String(await closedPort());
  engine = spawn(process.execPath, ['engine/src/main.ts'], {
    env: {
      ...kept,
      ENGINE_PORT: String(PORT),
      IBKR_PORT: gateway,
      IBKR_LIVE_PORT: gateway,
      DESK_DB_PATH: join(dir, 'desk-demo.db'),
      DESK_LIVE_DB_PATH: join(dir, 'desk-live.db'),
      DESK_SIM_DB_PATH: join(dir, 'desk-sim.db'),
      DESK_LISTS_PATH: join(dir, 'desk-lists.db'),
      // Never the repository's data/desk-lab.db: in a working copy, that is the trader's lab.
      DESK_LAB_DB_PATH: join(dir, 'desk-lab.db'),
      DESK_AUTH_PATH: join(dir, 'desk-auth.json'),
      DESK_WEB_ROOT: join(dir, 'no-page'),
      // The desk's zone, given to the page with the session.
      TZ: 'America/New_York',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  engine.stdout!.on('data', (chunk) => (output += chunk));
  engine.stderr!.on('data', (chunk) => (output += chunk));
  return () => output;
};
const answering = async (path: string, until = Date.now() + START_MS): Promise<Response> => {
  while (Date.now() < until) {
    const response = await fetch(`${BASE}${path}`).catch(() => null);
    if (response) return response;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`The engine does not answer on ${path}.`);
};

// The desk's account created as the first page does: its cookie.
const createAccount = async () => {
  const created = await fetch(`${BASE}${API.setup}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada', password: 'a password' }) });
  expect(created.status).toBe(204);
  return created.headers.get('set-cookie')!.split(';')[0]!;
};

describe('the engine, started as the service starts it', () => {
  it('without IB Gateway nor Alpaca keys, serves its page with no account open, says why, and keeps its files to its owner', async () => {
    // An older .env's DESK_BROKER, no longer read: said, never a reason not to start.
    const output = await start({ DESK_BROKER: 'fake' });
    const session = await answering(API.session);
    // Shut until its account exists, which the first page creates.
    expect(await session.json()).toEqual({ required: true, authenticated: false, setup: true });
    expect(output()).toMatch(/No desk account yet/);
    expect(output()).toMatch(/DESK_BROKER is no longer read/);
    const cookie = await createAccount();
    const headers = { 'content-type': 'application/json', cookie };
    const state = (await (await fetch(`${BASE}${API.session}`, { headers })).json()) as SessionState;
    expect(state).toMatchObject({ required: true, authenticated: true, name: 'Ada', mode: null, switching: null, timeZone: 'America/New_York', alpacaKeys: false });
    expect(state.failure).toMatch(/^Paper account.*: .+\nSimulation.*: .*Alpaca.*$/);
    expect(state.failure).not.toMatch(/requires|unavailable/);
    expect(output()).toMatch(/No account open/);
    // No account, no account's routes; the settings kept apart from any account still answer.
    expect((await fetch(`${BASE}${API.instruments}`, { headers })).status).toBe(404);
    expect(((await (await fetch(`${BASE}${API.dataSettings}`, { headers })).json()) as { news: { configured: boolean } }).news.configured).toBe(false);
    expect((await fetch(`${BASE}${API.prefs}/mantra`, { method: 'PUT', headers, body: '"One trade at a time"' })).status).toBe(204);
    expect(await (await fetch(`${BASE}${API.prefs}/mantra`, { headers })).json()).toBe('One trade at a time');
    // The Simulation, picked, says what it needs; the engine stays up, never a restart loop.
    const sim = await fetch(`${BASE}${API.accountSwitch}`, { method: 'POST', headers, body: JSON.stringify({ mode: 'sim' }) });
    expect(sim.status).toBe(409);
    expect(((await sim.json()) as { error: string }).error).toBe('The Simulation needs free Alpaca keys.');
    expect(engine!.exitCode).toBeNull();
    // Owner only: umask 077.
    expect(statSync(join(dir, 'desk-auth.json')).mode & 0o077).toBe(0);
  }, 60_000);

  it('with Alpaca keys, falls back on the Simulation when paper does not answer, on its own journal', async () => {
    alpaca = await startFakeAlpaca();
    await start({ ALPACA_API_KEY_ID: 'PKTESTKEY0001', ALPACA_API_SECRET_KEY: 'secretsecret0001', ALPACA_MARKET_URL: alpaca.url });
    await answering(API.session);
    const headers = { cookie: await createAccount() };
    // Why paper did not open, told with the account it fell back on.
    expect(await (await fetch(`${BASE}${API.session}`, { headers })).json()).toMatchObject({ mode: 'sim', alpacaKeys: true, failure: expect.stringMatching(/IB Gateway unreachable on .*:.*\./) });
    // The first list, US stocks only, every one on the market's prices.
    const instruments = (await (await fetch(`${BASE}${API.instruments}`, { headers })).json()) as Instrument[];
    expect(instruments.map((i) => [i.symbol, i.quotes])).toEqual(['AAPL', 'NVDA', 'MSFT', 'AMZN', 'META', 'TSLA'].map((symbol) => [symbol, 'alpaca']));
    // The news on the same market: its stream live, never Alpaca's own.
    const newsState = async () => ((await (await fetch(`${BASE}${API.dataSettings}`, { headers })).json()) as { news: { state: string } }).news.state;
    await expect.poll(newsState, { timeout: 10_000 }).toBe('live');
    // The journal of the Simulation, beside DESK_SIM_DB_PATH; that file itself is not opened.
    expect(statSync(join(dir, 'desk-sim-alpaca.db')).isFile()).toBe(true);
    expect(() => statSync(join(dir, 'desk-sim.db'))).toThrow();
  }, 60_000);

  it('posts to the trader’s webhook what he ticked: a price alert reached and Hermes’ notes, each once', async () => {
    const keys = mkdtempSync(join(tmpdir(), 'chat-'));
    const [key, cert] = [join(keys, 'key.pem'), join(keys, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    const received: string[] = [];
    chat = createChat({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        received.push((JSON.parse(body) as { text: string }).text);
        response.writeHead(204).end();
      });
    });
    await new Promise<void>((done) => chat!.listen(0, '127.0.0.1', done));
    const hook = `https://localhost:${(chat.address() as AddressInfo).port}/hook`;
    alpaca = await startFakeAlpaca();
    const output = await start({ ALPACA_API_KEY_ID: 'PKTESTKEY0001', ALPACA_API_SECRET_KEY: 'secretsecret0001', ALPACA_MARKET_URL: alpaca.url, NODE_EXTRA_CA_CERTS: cert });
    await answering(API.session);
    const headers = { 'content-type': 'application/json', cookie: await createAccount() };
    const send = (method: string, path: string, body?: unknown) => fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    expect(await (await send('PUT', API.webhookSettings, { url: hook })).json(), output()).toEqual({ configured: true, host: 'localhost' });
    expect(received).toEqual([expect.stringMatching(/^Flight Desk is connected\n/)]);
    expect(statSync(join(dir, 'webhook.json')).mode & 0o077).toBe(0);

    // Just under the last close, set as if the price came from below: the next quote reaches it.
    const { close } = ((await (await send('GET', `${API.bars}?symbol=AAPL&period=1D`)).json()) as Bar[]).at(-1)!;
    const cents = (value: number) => Math.round(value * 100) / 100;
    expect((await send('POST', API.priceAlerts, { symbol: 'AAPL', price: cents(close * 0.99), lastPrice: cents(close * 0.98) })).status).toBe(201);
    await expect.poll(() => received.length, { timeout: 20_000 }).toBe(2);
    expect(received[1]).toMatch(/^AAPL: alert .* triggered\nPrice /);
    expect((await (await send('GET', API.priceAlerts)).json()) as PriceAlert[]).toEqual([]);

    // Hermes' notes, through the tool he writes them with.
    const mcpPort = await closedPort();
    const route = { enabled: false, url: null };
    expect((await send('PUT', API.hermesSettings, { mcpEnabled: true, mcpHost: '127.0.0.1', mcpPort, reviews: route })).status).toBe(200);
    const { token } = (await (await send('POST', API.mcpToken, {})).json()) as { token: string };
    const hermes = new Client({ name: 'hermes-test', version: '1.0.0' });
    await hermes.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    const note = (kind: string, body: string, symbol?: string) => hermes.callTool({ name: 'record_coaching_note', arguments: { kind, body, symbol } });
    // Of Sunday's notes the summary alone; a conversation's note stays on the desk, as the weekly review once unticked.
    await note('note', 'AAPL: long, 10 shares.', 'AAPL');
    await note('note', '**Sunday summary**\nAAPL: its report.');
    await note('conversation', 'Waiting for the close.');
    await note('signal', '**Daily signal**: AAPL.', 'AAPL');
    await expect.poll(() => received.slice(2).sort(), { timeout: 10_000 }).toEqual(['Daily signal: AAPL.', 'Sunday summary\nAAPL: its report.']);
    // The week's review down to its detail, which stays on the desk.
    await note('weekly', 'Weekly review: 9 trades\n\n- For you: PEP has no stop.\n\n## Detail\n\n- KO in at 61.20.');
    await expect.poll(() => received.at(-1), { timeout: 10_000 }).toBe('Weekly review: 9 trades\n\n- For you: PEP has no stop.\n\nThe rest is on the desk.');
    expect((await send('PUT', `${API.prefs}/notifications`, { webhook: ['signal'] })).status).toBe(204);
    await note('weekly', 'A quiet week.');
    await note('signal', 'Daily signal: nothing passes the filter today.');
    await expect.poll(() => received.at(-1), { timeout: 10_000 }).toBe('Daily signal: nothing passes the filter today.');
    expect(received).toHaveLength(6);
    await hermes.close();
    rmSync(keys, { recursive: true, force: true });
  }, 60_000);
});
