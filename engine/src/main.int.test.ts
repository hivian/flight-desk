import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../shared/api.ts';
import type { Instrument, SessionState } from '../../shared/schemas.ts';
import { openDatabase } from './db/database.ts';
import { createPrefStore, LANGUAGE_PREF } from './settings/pref-store.ts';
import { startFakeAlpaca, type FakeAlpaca } from './testing/fake-alpaca.ts';

// The engine as the service starts it (node engine/src/main.ts), in a folder of its own, no IB Gateway answering: what
// its wiring opens and serves, from outside, as the page sees it.
const PORT = 30_000 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const KEYS = ['DESK_BROKER', 'ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY', 'ALPACA_MARKET_URL', 'EULERPOOL_API_KEY', 'HERMES_WEBHOOK_URL', 'HERMES_WEBHOOK_SECRET', 'IBKR_HOST', 'IBKR_PORT', 'IBKR_LIVE_HOST', 'IBKR_LIVE_PORT'];
// Paper waits this long for a gateway that may be starting, then the start goes on.
const START_MS = 40_000;

let engine: ChildProcess | null = null;
let alpaca: FakeAlpaca | null = null;
let dir = '';
afterEach(async () => {
  engine?.kill();
  engine = null;
  await alpaca?.close();
  alpaca = null;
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
  throw new Error(`Le moteur ne répond pas sur ${path}.`);
};

// The desk's account created as the first page does: its cookie.
const createAccount = async () => {
  const created = await fetch(`${BASE}${API.setup}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada', password: 'un mot de passe' }) });
  expect(created.status).toBe(204);
  return created.headers.get('set-cookie')!.split(';')[0]!;
};

describe('the engine, started as the service starts it', () => {
  it('without IB Gateway nor Alpaca keys, serves its page with no account open, says why, and keeps its files to its owner', async () => {
    // An older .env's DESK_BROKER, no longer read: said, never a reason not to start.
    // The language kept from a former run: what the engine writes follows it from its very first texts.
    const kept = mkdtempSync(join(tmpdir(), 'desk-lists-'));
    const lists = join(kept, 'desk-lists.db');
    const db = openDatabase(lists);
    createPrefStore(db).set(LANGUAGE_PREF, 'en', Date.now());
    db.close();
    const output = await start({ DESK_BROKER: 'fake', DESK_LISTS_PATH: lists });
    const session = await answering(API.session);
    // Shut until its account exists, which the first page creates.
    expect(await session.json()).toEqual({ required: true, authenticated: false, setup: true });
    expect(output()).toMatch(/Poste sans compte/);
    expect(output()).toMatch(/DESK_BROKER n’est plus lu/);
    const cookie = await createAccount();
    const headers = { 'content-type': 'application/json', cookie };
    const state = (await (await fetch(`${BASE}${API.session}`, { headers })).json()) as SessionState;
    expect(state).toMatchObject({ required: true, authenticated: true, name: 'Ada', mode: null, switching: null, timeZone: 'America/New_York', alpacaKeys: false });
    expect(state.failure).toMatch(/^Paper account.*: .+\nSimulation.*: .*Alpaca.*$/);
    expect(state.failure).not.toMatch(/demande|injoignable/);
    expect(output()).toMatch(/Aucun compte ouvert/);
    // No account, no account's routes; the settings kept apart from any account still answer.
    expect((await fetch(`${BASE}${API.instruments}`, { headers })).status).toBe(404);
    expect(((await (await fetch(`${BASE}${API.dataSettings}`, { headers })).json()) as { news: { configured: boolean } }).news.configured).toBe(false);
    expect(await (await fetch(`${BASE}${API.prefs}/language`, { headers })).json()).toBe('en');
    expect((await fetch(`${BASE}${API.prefs}/language`, { method: 'PUT', headers, body: '"fr"' })).status).toBe(204);
    // The Simulation, picked, says what it needs; the engine stays up, never a restart loop.
    const sim = await fetch(`${BASE}${API.accountSwitch}`, { method: 'POST', headers, body: JSON.stringify({ mode: 'sim' }) });
    expect(sim.status).toBe(409);
    expect(((await sim.json()) as { error: string }).error).toBe('La Simulation demande les clés gratuites d’Alpaca.');
    expect(engine!.exitCode).toBeNull();
    // Owner only: umask 077.
    expect(statSync(join(dir, 'desk-auth.json')).mode & 0o077).toBe(0);
    rmSync(kept, { recursive: true, force: true });
  }, 60_000);

  it('with Alpaca keys, falls back on the Simulation when paper does not answer, on its own journal', async () => {
    alpaca = await startFakeAlpaca();
    await start({ ALPACA_API_KEY_ID: 'PKTESTKEY0001', ALPACA_API_SECRET_KEY: 'secretsecret0001', ALPACA_MARKET_URL: alpaca.url });
    await answering(API.session);
    const headers = { cookie: await createAccount() };
    // Why paper did not open, told with the account it fell back on.
    expect(await (await fetch(`${BASE}${API.session}`, { headers })).json()).toMatchObject({ mode: 'sim', alpacaKeys: true, failure: expect.stringMatching(/IB Gateway injoignable/) });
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
});
