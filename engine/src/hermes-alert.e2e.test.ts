import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API } from '../../shared/api.ts';
import { DOCKER_HOST_IP, type Bar } from '../../shared/schemas.ts';
import { TRADER_BROWSER, returningTrader } from './browser-fixtures.ts';
import { startFakeAlpaca, type FakeAlpaca } from './testing/fake-alpaca.ts';

// A price alert from end to end, to the real Hermes: the engine started as the service starts it, on the Simulation
// (the market of this machine's fake Alpaca) and in a folder of its own, sends it on the alert route the desk is set
// with on the demo account; Hermes posts it to Discord. Each run leaves one message there.
const RUN = process.env.E2E_TESTS === '1';
const DEMO_JOURNAL = fileURLToPath(new URL('../../data/desk-demo.db', import.meta.url));
const WEB_ROOT = fileURLToPath(new URL('../../dist/web', import.meta.url));
const PORT = 40_000 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
// Kept out of the engine started here: no real broker, no paid service, no route but the one this test sets.
const KEYS = ['ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY', 'ALPACA_MARKET_URL', 'EULERPOOL_API_KEY', 'HERMES_WEBHOOK_URL', 'HERMES_WEBHOOK_SECRET', 'IBKR_HOST', 'IBKR_PORT', 'IBKR_LIVE_HOST', 'IBKR_LIVE_PORT'];
const TEST_MS = 60_000;
// The engine sends a price alert reached within 5 s; Hermes answers within a few.
const SENT_WITHIN_MS = 20_000;

// The alert route of the demo account's journal, read without being shown: none when the desk was never set with one.
function demoAlertRoute(): { url: string; secret: string } | null {
  if (!existsSync(DEMO_JOURNAL)) return null;
  const db = new Database(DEMO_JOURNAL, { readonly: true });
  try {
    const row = db.prepare<[], { json: string }>("SELECT value_json AS json FROM desk_setting WHERE key = 'hermes'").get();
    const alerts = row ? (JSON.parse(row.json) as { alerts?: { enabled: boolean; url: string | null; secret: string | null } }).alerts : undefined;
    return alerts?.enabled && alerts.url && alerts.secret ? { url: alerts.url, secret: alerts.secret } : null;
  } finally {
    db.close();
  }
}
const route = RUN ? demoAlertRoute() : null;

// A port nothing listens on: the gateways' here, so that the engine falls back on the Simulation.
const closedPort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

const answering = async (path: string, until = Date.now() + 40_000): Promise<Response> => {
  while (Date.now() < until) {
    const response = await fetch(`${BASE}${path}`).catch(() => null);
    if (response) return response;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Le moteur ne répond pas sur ${path}.`);
};
let cookie = '';
const send = (method: string, path: string, body: unknown) => fetch(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
const read = (path: string) => fetch(`${BASE}${path}`, { headers: { cookie } });

describe.skipIf(!route)('a price alert reached, sent by the desk to the real Hermes', { timeout: TEST_MS }, () => {
  let dir = '';
  let engine: ChildProcess | null = null;
  let alpaca: FakeAlpaca | null = null;
  let browser: Browser;
  let output = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'desk-hermes-'));
    alpaca = await startFakeAlpaca();
    const gateway = String(await closedPort());
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !KEYS.includes(key)));
    engine = spawn(process.execPath, ['engine/src/main.ts'], {
      env: {
        ...env,
        ENGINE_PORT: String(PORT),
        IBKR_PORT: gateway,
        IBKR_LIVE_PORT: gateway,
        ALPACA_API_KEY_ID: 'PKTESTKEY0001',
        ALPACA_API_SECRET_KEY: 'secretsecret0001',
        ALPACA_MARKET_URL: alpaca.url,
        DESK_DB_PATH: join(dir, 'desk-demo.db'),
        DESK_LIVE_DB_PATH: join(dir, 'desk-live.db'),
        DESK_SIM_DB_PATH: join(dir, 'desk-sim.db'),
        DESK_LISTS_PATH: join(dir, 'desk-lists.db'),
        // Never the repository's data/desk-lab.db: in a working copy, that is the trader's lab.
        DESK_LAB_DB_PATH: join(dir, 'desk-lab.db'),
        DESK_AUTH_PATH: join(dir, 'desk-auth.json'),
        DESK_WEB_ROOT: WEB_ROOT,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    engine.stdout!.on('data', (chunk) => (output += chunk));
    engine.stderr!.on('data', (chunk) => (output += chunk));
    browser = await chromium.launch();
  }, TEST_MS);

  afterAll(async () => {
    await browser?.close();
    engine?.kill();
    await alpaca?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('triggers on the Simulation\'s quotes, says it on the page, and Hermes takes it', async () => {
    await answering(API.session);
    const created = await send('POST', API.setup, { name: 'Ada', password: 'un mot de passe' });
    expect(created.status).toBe(204);
    cookie = created.headers.get('set-cookie')!.split(';')[0]!;
    const settings = await send('PUT', API.hermesSettings, {
      mcpEnabled: false,
      mcpHost: DOCKER_HOST_IP,
      mcpPort: 8652,
      alerts: { enabled: true, url: route!.url, secret: route!.secret },
      reviews: { enabled: false, url: null },
    });
    expect(settings.status).toBe(200);

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...TRADER_BROWSER });
    const [name, value] = cookie.split('=') as [string, string];
    await page.context().addCookies([{ name, value, url: BASE }]);
    await returningTrader(page);
    await page.goto(BASE);
    await page.getByRole('button', { name: 'Achat', exact: true }).waitFor();

    // Just under AAPL's last close, posed as if the price came from below: the next quote reaches it.
    const bars = (await (await read(`${API.bars}?symbol=AAPL&period=1D`)).json()) as Bar[];
    const close = bars.at(-1)!.close;
    const round = (value: number) => Math.round(value * 100) / 100;
    const posed = await send('POST', API.priceAlerts, { symbol: 'AAPL', price: round(close * 0.99), lastPrice: round(close * 0.98) });
    expect(posed.status).toBe(201);

    await page.getByRole('status').filter({ hasText: 'AAPL : alerte' }).waitFor({ timeout: SENT_WITHIN_MS });

    // The engine's alert log, in its own journal: delivered once Hermes answered it, with the reason otherwise.
    const sends = () => {
      const db = new Database(join(dir, 'desk-sim-alpaca.db'), { readonly: true });
      try {
        return db.prepare<[], { delivered: number; error: string | null }>("SELECT delivered, error FROM alert WHERE key LIKE 'price-alert:%'").all();
      } finally {
        db.close();
      }
    };
    await expect.poll(() => sends().length, { timeout: SENT_WITHIN_MS }).toBeGreaterThan(0);
    expect(sends(), output).toEqual([{ delivered: 1, error: null }]);
    // Sent once: the quotes that follow leave it.
    await page.waitForTimeout(6_000);
    expect(sends()).toHaveLength(1);
    expect((await (await read(API.priceAlerts)).json()) as unknown[]).toEqual([]);
  });
});
