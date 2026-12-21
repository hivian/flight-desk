import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../shared/api.ts';

// The engine as the service starts it (node engine/src/main.ts), on the simulated broker and in a folder of its own:
// what its wiring opens, serves and switches, from outside, as the page sees it.
const PORT = 30_000 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const KEYS = ['ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY', 'EULERPOOL_API_KEY', 'HERMES_WEBHOOK_URL', 'HERMES_WEBHOOK_SECRET', 'DESK_BROKER'];

let engine: ChildProcess | null = null;
let dir = '';
afterEach(() => {
  engine?.kill();
  engine = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const start = () => {
  dir = mkdtempSync(join(tmpdir(), 'desk-engine-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !KEYS.includes(key)));
  engine = spawn(process.execPath, ['engine/src/main.ts'], {
    env: {
      ...env,
      ENGINE_PORT: String(PORT),
      DESK_BROKER: 'fake',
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  engine.stdout!.on('data', (chunk) => (output += chunk));
  engine.stderr!.on('data', (chunk) => (output += chunk));
  return () => output;
};
const answering = async (path: string, until = Date.now() + 20_000): Promise<Response> => {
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
  it('opens the paper account on the simulated broker, seeds the first list, and keeps its files to its owner', async () => {
    const output = start();
    const session = await answering(API.session);
    // Shut until its account exists, which the first page creates.
    expect(await session.json()).toEqual({ required: true, authenticated: false, setup: true });
    expect(output()).toMatch(/Poste sans compte/);
    expect((await fetch(`${BASE}${API.instruments}`)).status).toBe(401);
    const cookie = await createAccount();
    const headers = { cookie };
    expect(await (await fetch(`${BASE}${API.session}`, { headers })).json()).toEqual({ required: true, authenticated: true, name: 'Ada', broker: 'fake', mode: 'paper', switching: null, failure: null, timeZone: 'America/New_York', realPrices: false });
    expect((await (await fetch(`${BASE}${API.instruments}`, { headers })).json()).length).toBeGreaterThan(0);
    const { watchlists } = await (await fetch(`${BASE}${API.watchlists}`, { headers })).json();
    expect(watchlists.map((l: { name: string }) => l.name)).toEqual(['Watchlist']);
    const stream = await fetch(`${BASE}${API.liveStream}`, { headers });
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toMatch(/text\/event-stream/);
    await stream.body!.cancel();
    // Owner only: umask 077.
    expect(statSync(join(dir, 'desk-demo.db')).mode & 0o077).toBe(0);
  }, 40_000);

  it('switches to the simulation, keeps the choice for the next start, and refuses the real account on the simulated broker', async () => {
    start();
    await answering(API.session);
    const headers = { 'content-type': 'application/json', cookie: await createAccount() };
    const live = await fetch(`${BASE}${API.accountSwitch}`, { method: 'POST', headers, body: JSON.stringify({ mode: 'live', confirmLive: true }) });
    expect(live.status).toBe(409);
    const sim = await fetch(`${BASE}${API.accountSwitch}`, { method: 'POST', headers, body: JSON.stringify({ mode: 'sim' }) });
    expect(sim.status).toBe(202);
    // The server closes and opens again on the new account.
    const until = Date.now() + 20_000;
    let mode = '';
    while (Date.now() < until && mode !== 'sim') {
      mode = ((await (await fetch(`${BASE}${API.session}`, { headers }).catch(() => answering(API.session))).json().catch(() => ({}))) as { mode?: string }).mode ?? '';
      if (mode !== 'sim') await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(mode).toBe('sim');
    expect(JSON.parse(readFileSync(join(dir, 'desk-account.json'), 'utf8'))).toEqual({ mode: 'sim', prices: 'simulated' });
  }, 40_000);
});
