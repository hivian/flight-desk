import type { Socket } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createTcpServer, type Server as TcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import type { LiveOutage, Bar, Company, Instrument, Period, ScanRow, SymbolMatch, WatchItem, WatchlistsState } from '../../shared/schemas.ts';
import { IbkrDouble } from './testing/ibkr-double.ts';
import { barsLiveFeed } from './broker/market-routes.ts';
import { openDatabase } from './db/database.ts';
import { createDesk } from './desk.ts';
import type { Statements } from './fundamentals/eulerpool.ts';
import { createFundamentalsStore, NO_KEY } from './fundamentals/fundamentals-store.ts';
import { createCompanyStore } from './fundamentals/company.ts';
import { createUsIsins } from './fundamentals/us-isins.ts';
import { fakeSimulation } from './testing/fake-alpaca.ts';
import { buildAccountlessServer, buildServer } from './server.ts';
import { createPrefStore } from './settings/pref-store.ts';
import { cookieValue, createDeskAuth, SESSION_COOKIE, setDeskPassword } from './settings/desk-auth.ts';
import { SIMULATED_NOW } from './test-fixtures.ts';

// The routes the other suites leave aside: the market data of the chart, Hermes' test alert, IB Gateway's window, the
// Flex settings, the rules and notes, the logos, the account switch, the page served and the errors.
const dirs: string[] = [];
const closers: (() => unknown)[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type ServeOptions = Partial<Parameters<typeof buildServer>[0]>;
const serve = (options: ServeOptions = {}, gateway = new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 })) => {
  const app = buildServer({ ...createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW), allowedHosts: new Set(['localhost']), logger: false, ...options });
  closers.push(() => app.close());
  return app;
};

const PERIODS = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31'];
const statements = (currency: string): Statements => ({
  currency,
  quarters: PERIODS.map((period) => ({ period, revenue: 1000, eps: 1, ebit: 150, amortization: 50, fcf: 100, netDebt: 1000, shares: 100 })),
  closes: PERIODS.map((period) => ({ time: Date.parse(`${period}T16:00:00Z`), close: 50 })),
});
const company: Company = { name: 'Airbus SE', sector: 'Industrials', industry: null, country: 'NL', employees: null, website: null, earnings: [], dividends: [], splits: [] };

describe('fundamentals and company of the chart', () => {
  it('say there is no key, then serve a followed stock by its ISIN, priced on the chart when the currencies agree', async () => {
    expect((await serve().inject(`${API.fundamentals}?symbol=AIR`)).json()).toEqual({ error: NO_KEY });
    expect((await serve().inject(`${API.company}?symbol=AIR`)).statusCode).toBe(404);

    const fundamentals = createFundamentalsStore(tempDir('fundamentals-'), 'k', { fetch: async () => statements('EUR'), now: () => SIMULATED_NOW });
    const companies = createCompanyStore(tempDir('company-'), 'k', { fetch: async () => company, now: () => SIMULATED_NOW });
    const app = serve({ fundamentals, company: companies });
    const read = await app.inject(`${API.fundamentals}?symbol=AIR`);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ currency: 'EUR', chartPriced: true, quarters: [{ period: '2025-12-31', pe: 12.5 }] });
    expect((await app.inject(`${API.company}?symbol=AIR`)).json()).toMatchObject({ name: 'Airbus SE', sector: 'Industrials' });

    // In another currency than the chart's: the P/E keeps the quarter's own.
    const usd = serve({ fundamentals: createFundamentalsStore(tempDir('fundamentals-'), 'k', { fetch: async () => statements('USD'), now: () => SIMULATED_NOW }) });
    expect((await usd.inject(`${API.fundamentals}?symbol=AIR`)).json()).toMatchObject({ chartPriced: false });
  });

  it('find a Simulation stock’s ISIN for its company, and say when the Simulation has none', async () => {
    const isins = createUsIsins({ file: join(tempDir('isins-'), 'us-isins.json'), key: () => 'k', fetcher: (async () => Response.json({ results: [] })) as unknown as typeof fetch, log: () => undefined });
    const stock = (symbol: string) => ({ symbol, currency: 'USD', primaryExchange: 'NASDAQ' }) as const;
    const { broker } = await fakeSimulation({ now: () => SIMULATED_NOW, follow: [stock('AAPL'), stock('XYZW')], isins });
    const asked: string[] = [];
    const companies = createCompanyStore(tempDir('company-'), 'k', { fetch: async (_key, isin) => (asked.push(isin), company), now: () => SIMULATED_NOW });
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), broker, () => SIMULATED_NOW), company: companies, allowedHosts: new Set(['localhost']), logger: false });
    // Apple's from the lab's list; the other stock searched for, found nowhere.
    expect((await app.inject(`${API.company}?symbol=AAPL`)).statusCode).toBe(200);
    expect(asked).toEqual(['US0378331005']);
    const missing = await app.inject(`${API.company}?symbol=XYZW`);
    expect(missing.statusCode).toBe(404);
    expect(missing.json<{ error: string }>().error).toMatch(/^No fundamentals for XYZW in the Simulation/);
    await app.close();
    broker.close();
  });

  it('refuse a stock without ISIN, a bad query, and say why when Eulerpool fails', async () => {
    const failing = async () => {
      throw new Error('Eulerpool answered 500.');
    };
    const app = serve({
      fundamentals: createFundamentalsStore(tempDir('fundamentals-'), 'k', { fetch: failing, now: () => SIMULATED_NOW }),
      company: createCompanyStore(tempDir('company-'), 'k', { fetch: failing, now: () => SIMULATED_NOW }),
    });
    expect((await app.inject(`${API.fundamentals}?symbol=NOPE`)).json().error).toMatch(/ISIN/);
    expect((await app.inject(`${API.company}?symbol=NOPE`)).json().error).toMatch(/ISIN/);
    expect((await app.inject(API.fundamentals)).statusCode).toBe(400);
    expect((await app.inject(API.company)).statusCode).toBe(400);
    const down = await app.inject(`${API.fundamentals}?symbol=AIR`);
    expect(down.statusCode).toBe(503);
    expect(down.json().error).toMatch(/500/);
    expect((await app.inject(`${API.company}?symbol=AIR`)).statusCode).toBe(503);
  });
});

describe('bars', () => {
  it('say why the broker gave none', async () => {
    const broken = new (class extends IbkrDouble {
      override async bars(): Promise<Bar[]> {
        throw new Error('IBKR does not answer');
      }
    })({ now: () => SIMULATED_NOW, tickMs: 0 });
    const answer = await serve({}, broken).inject(`${API.bars}?symbol=AIR&period=5m`);
    expect(answer.statusCode).toBe(503);
    expect(answer.json().error).toMatch(/IBKR does not answer/);
  });

  it('feed the live stream only when its address names a symbol and a period', () => {
    const onBar = vi.fn((_symbol: string, _period: Period, listener: (bar: Bar) => void) => {
      listener({ time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 });
      return () => undefined;
    });
    expect(barsLiveFeed({ onBar }, {})).toBeNull();
    const send = vi.fn();
    barsLiveFeed({ onBar }, { symbol: 'AIR', period: '5m' })!(send);
    expect(onBar.mock.calls[0]!.slice(0, 2)).toEqual(['AIR', '5m']);
    expect(send).toHaveBeenCalledWith(STREAM_EVENT.bar, expect.objectContaining({ close: 1.5 }));
  });
});

describe("IB Gateway's window", () => {
  const PASSWORD = 'correct horse battery';
  const guarded = (screen: { port: number; passwordFile: string | null }) => {
    const authFile = join(tempDir('auth-'), 'desk-auth.json');
    const app = serve({ auth: createDeskAuth(authFile, Date.now), gatewayScreen: { host: '127.0.0.1', ...screen } });
    return { app, authFile };
  };
  const login = async (app: ReturnType<typeof serve>) => {
    const answer = await app.inject({ method: 'POST', url: API.session, payload: { password: PASSWORD } });
    return `${SESSION_COOKIE}=${cookieValue(String(answer.headers['set-cookie']).split(';')[0], SESSION_COOKIE)}`;
  };

  it('stays shut on a desk without a password, then gives the window password once one is set and its file is there', async () => {
    const passwordFile = join(tempDir('vnc-'), 'vnc_password');
    const { app, authFile } = guarded({ port: 5900, passwordFile });
    // Without its account the whole desk is shut.
    expect((await app.inject(API.gatewayScreenPassword)).statusCode).toBe(401);
    setDeskPassword(authFile, PASSWORD);
    const cookie = await login(app);
    expect((await app.inject({ url: API.gatewayScreenPassword, headers: { cookie } })).statusCode).toBe(503);
    writeFileSync(passwordFile, 'vnc-secret\n');
    expect((await app.inject({ url: API.gatewayScreenPassword, headers: { cookie } })).json()).toEqual({ password: 'vnc-secret' });
  });

  it('relays the window both ways between the page and the VNC server', async () => {
    const sockets: Socket[] = [];
    const vnc: TcpServer = createTcpServer((socket) => {
      sockets.push(socket);
      socket.on('data', (data: Buffer) => socket.write(Buffer.concat([Buffer.from('echo:'), data])));
    });
    await new Promise<void>((resolve) => vnc.listen(0, '127.0.0.1', resolve));
    closers.push(() => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => vnc.close(resolve));
    });
    const { app, authFile } = guarded({ port: (vnc.address() as { port: number }).port, passwordFile: null });
    setDeskPassword(authFile, PASSWORD);
    const cookie = await login(app);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const socket = new WebSocket(`ws://localhost:${port}${API.gatewayScreen}`, { headers: { cookie } } as unknown as string[]);
    socket.binaryType = 'arraybuffer';
    const echoed = await new Promise<string>((resolve, reject) => {
      socket.onopen = () => socket.send(new TextEncoder().encode('hello'));
      socket.onmessage = (event) => resolve(Buffer.from(event.data as ArrayBuffer).toString());
      socket.onerror = () => reject(new Error('websocket error'));
    });
    expect(echoed).toBe('echo:hello');
    socket.close();
  });
});

describe('Flex settings', () => {
  it('asks for the token the first time, and keeps nothing without it', async () => {
    const app = serve();
    const refused = await app.inject({ method: 'PUT', url: API.flexSettings, payload: { queryId: '123456' } });
    expect(refused.statusCode).toBe(400);
    expect((await app.inject(API.flexSettings)).json()).toMatchObject({ configured: false });
  });
});

describe('rules of process and notes', () => {
  it('writes a rule, refuses a decision on a missing one or one it cannot take, and lists the notes', async () => {
    const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    const written = await app.inject({ method: 'POST', url: API.rules, payload: { text: 'No more than three trades a day' } });
    expect(written.statusCode).toBe(201);
    const [rule] = written.json<{ id: string; status: string }[]>();
    expect(rule).toMatchObject({ status: 'adopted' });
    expect((await app.inject({ method: 'POST', url: API.rules, payload: { text: '' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: `${API.rules}/nope`, payload: { status: 'retired' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `${API.rules}/${rule!.id}`, payload: { status: 'adopted' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: `${API.rules}/${rule!.id}`, payload: { status: 'retired' } })).json()).toMatchObject([{ status: 'retired' }]);

    desk.coaching.recordNote('weekly', 'A quiet week.', SIMULATED_NOW);
    expect((await app.inject(API.coaching)).json()).toMatchObject([{ kind: 'weekly', body: 'A quiet week.' }]);
  });

  it('keeps how far the journal is read, never back, and tells every page', async () => {
    const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    const first = desk.coaching.recordNote('signal', 'Daily signal: SYM.', SIMULATED_NOW, 'SYM');
    const second = desk.coaching.recordNote('weekly', 'A quiet week.', SIMULATED_NOW + 1);
    expect((await app.inject(API.journalRead)).json()).toEqual({ seen: 0, unread: 2 });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const page = new AbortController();
    const stream = (await fetch(`http://localhost:${port}${API.liveStream}`, { signal: page.signal })).body!.getReader();
    const put = (seen: unknown) => app.inject({ method: 'PUT', url: API.journalRead, payload: { seen } });
    expect((await put(first)).json()).toEqual({ seen: first, unread: 1 });
    let told = '';
    while (!told.includes(`event: ${STREAM_EVENT.journalRead}`)) told += new TextDecoder().decode((await stream.read()).value);
    expect(told).toContain(`data: ${JSON.stringify({ seen: first, unread: 1 })}`);
    page.abort();
    expect((await put(0)).json()).toEqual({ seen: first, unread: 1 });
    expect((await put(second)).json()).toEqual({ seen: second, unread: 0 });
    expect((await put(-1)).statusCode).toBe(400);
  });
});

describe('the live account cut off from IBKR', () => {
  it('is told to the pages with the account, each change at once, until the server closes', async () => {
    let outage: LiveOutage = { paperAt: 1_800_000_000_000 };
    const watchers = new Set<() => void>();
    const app = serve({ liveOutage: { state: () => outage, watch: (watcher) => (watchers.add(watcher), () => void watchers.delete(watcher)) } });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const page = new AbortController();
    const stream = (await fetch(`http://localhost:${port}${API.liveStream}`, { signal: page.signal })).body!.getReader();
    let told = '';
    const reads = async (text: string) => {
      while (!told.includes(text)) told += new TextDecoder().decode((await stream.read()).value);
    };
    await reads('"paperAt":1800000000000');
    outage = { standIn: 'back' };
    for (const watcher of watchers) watcher();
    await reads('"standIn":"back"');
    page.abort();
    await app.close();
    expect(watchers.size).toBe(0);
  });
});

describe('logos', () => {
  it('serves a logo as a sandboxed document, none when the source has none', async () => {
    const logos = async (symbol: string) => (symbol === 'AIR' ? { type: 'image/svg+xml', body: Buffer.from('<svg/>') } : null);
    const app = serve({ logos });
    const logo = await app.inject(`${API.logos}/AIR?exchange=SBF`);
    expect(logo.statusCode).toBe(200);
    expect(logo.headers['content-security-policy']).toMatch(/sandbox/);
    expect(logo.headers['content-type']).toBe('image/svg+xml');
    expect((await app.inject(`${API.logos}/NOPE`)).statusCode).toBe(404);
    expect((await serve().inject(`${API.logos}/AIR`)).statusCode).toBe(404);
  });
});

describe('account switch and logout', () => {
  it('refuses without a session to switch, asks the real account for a plain yes, and says what the switch answered', async () => {
    expect((await serve().inject({ method: 'POST', url: API.accountSwitch, payload: { mode: 'paper' } })).statusCode).toBe(400);
    expect((await serve().inject({ method: 'POST', url: API.accountLogout })).statusCode).toBe(409);

    const switchTo = vi.fn(async (mode: string) => (mode === 'sim' ? { error: 'Simulation unavailable.' } : { mode }));
    const logout = vi.fn(async () => ({ state: 'logged-out' }));
    const app = serve({ accountSwitch: { switchTo, logout } as unknown as ServeOptions['accountSwitch'] });
    expect((await app.inject({ method: 'POST', url: API.accountSwitch, payload: { mode: 'live' } })).json().error).toMatch(/The live account needs an explicit confirmation\./);
    expect(switchTo).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'POST', url: API.accountSwitch, payload: { mode: 'live', confirmLive: true } })).statusCode).toBe(202);
    expect((await app.inject({ method: 'POST', url: API.accountSwitch, payload: { mode: 'sim' } })).statusCode).toBe(409);
    await app.inject({ method: 'POST', url: API.accountSwitch, payload: { mode: 'paper', stay: true } });
    expect(switchTo.mock.calls).toEqual([['live', undefined], ['sim', undefined], ['paper', true]]);
    expect((await app.inject({ method: 'POST', url: API.accountSwitch, payload: { mode: 'live', stay: true } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: API.accountLogout })).statusCode).toBe(202);
    logout.mockResolvedValueOnce({ error: 'No session.' } as never);
    expect((await app.inject({ method: 'POST', url: API.accountLogout })).statusCode).toBe(409);
  });

  it('answers the live account’s login window without ever switching, to a signed-in browser alone', async () => {
    const id = '1798200000000-0.4821';
    const url = `${API.liveLogin}/${id}`;
    expect((await serve().inject({ method: 'POST', url, payload: {} })).statusCode).toBe(400);
    const switchTo = vi.fn();
    const giveUpLive = vi.fn();
    const askLive = vi.fn<() => Promise<object>>(async () => ({ error: 'Live account not connected.', needsLogin: true }));
    const accountSwitch = { switchTo, askLive, giveUpLive, state: () => ({ switching: null, failure: null }) } as unknown as ServeOptions['accountSwitch'];
    const app = serve({ accountSwitch });
    const waiting = await app.inject({ method: 'POST', url, payload: {} });
    expect(askLive).toHaveBeenLastCalledWith(id);
    expect([waiting.statusCode, waiting.json()]).toEqual([409, { error: 'Live account not connected.', needsLogin: true }]);
    askLive.mockResolvedValue({ ready: true });
    const ready = await app.inject({ method: 'POST', url, payload: { mode: 'live', confirmLive: true } });
    expect([ready.statusCode, ready.json()]).toEqual([200, { ready: true }]);
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(204);
    // Its window named, by its page's id alone.
    for (const method of ['POST', 'DELETE'] as const) expect((await app.inject({ method, url: `${API.liveLogin}/${encodeURIComponent('not an id')}`, payload: {} })).statusCode).toBe(400);
    expect(giveUpLive.mock.calls).toEqual([[id]]);
    expect(askLive).toHaveBeenCalledTimes(2);
    expect(switchTo).not.toHaveBeenCalled();

    const path = join(tempDir('auth-'), 'desk-auth.json');
    setDeskPassword(path, 'a password');
    const guarded = serve({ accountSwitch, auth: createDeskAuth(path, Date.now) });
    for (const method of ['POST', 'DELETE'] as const) expect((await guarded.inject({ method, url })).statusCode).toBe(401);
    expect(giveUpLive).toHaveBeenCalledTimes(1);
  });

  it('tells the login window’s step, asked afresh each time, and nothing it is not sure of', async () => {
    expect((await serve().inject(API.liveLogin)).statusCode).toBe(400);
    const loginState = vi.fn<() => Promise<object>>(async () => ({ step: 'login', mark: '2026-12-28 09:36:44:230' }));
    const accountSwitch = { loginState } as unknown as ServeOptions['accountSwitch'];
    const app = serve({ accountSwitch });
    expect((await app.inject(API.liveLogin)).json()).toEqual({ step: 'login', mark: '2026-12-28 09:36:44:230' });
    loginState.mockResolvedValueOnce({ step: 'code', mark: '2026-12-28 09:46:32:278' });
    expect((await app.inject(API.liveLogin)).json().step).toBe('code');
    // The gateway's log out of reach.
    loginState.mockRejectedValueOnce(new Error('docker: not found'));
    const unknown = await app.inject(API.liveLogin);
    expect([unknown.statusCode, unknown.json()]).toEqual([200, { step: null, mark: '' }]);

    const path = join(tempDir('auth-'), 'desk-auth.json');
    setDeskPassword(path, 'a password');
    expect((await serve({ accountSwitch, auth: createDeskAuth(path, Date.now) }).inject(API.liveLogin)).statusCode).toBe(401);
    expect(loginState).toHaveBeenCalledTimes(3);
  });
});

describe('the page and the errors', () => {
  it('serves the page for any address outside the API, a plain 404 inside it, and a malformed body as invalid', async () => {
    const root = tempDir('web-');
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Flight Desk</title>');
    const app = serve({ webRoot: root });
    const page = await app.inject('/trades');
    expect(page.statusCode).toBe(200);
    expect(page.body).toMatch(/Flight Desk/);
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect((await app.inject('/api/nope')).json()).toEqual({ error: 'Unknown route.' });
    const malformed = await app.inject({ method: 'POST', url: API.orders, headers: { 'content-type': 'application/json' }, payload: '{not json' });
    expect(malformed.statusCode).toBe(400);
    expect(Object.keys(malformed.json())).toEqual(['error']);
    // A page not built yet: the API still answers.
    expect((await serve({ webRoot: join(root, 'missing') }).inject(API.instruments)).statusCode).toBe(200);
  });
});

describe('the desk with no account open', () => {
  it('serves its page and keeps its settings, every other route unknown', async () => {
    const root = tempDir('web-');
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Flight Desk</title>');
    const app = buildAccountlessServer({ prefs: createPrefStore(openDatabase(':memory:')), now: () => SIMULATED_NOW, allowedHosts: new Set(['localhost']), logger: false, webRoot: root });
    closers.push(() => app.close());
    expect((await app.inject('/')).body).toMatch(/Flight Desk/);
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/chart`, payload: { period: '1D' } })).statusCode).toBeLessThan(300);
    expect((await app.inject(`${API.prefs}/chart`)).body).toContain('1D');
    expect((await app.inject(API.instruments)).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: API.orders, payload: {} })).statusCode).toBe(404);
  });
});

describe('what the market data source refuses', () => {
  class Down extends IbkrDouble {
    override async scan(): Promise<ScanRow[]> {
      throw new Error('scanner cut');
    }
    marketContext = async (): Promise<never> => {
      throw new Error('IBKR does not answer');
    };
  }
  it('is said by the scanner, the market context and the Fear & Greed Index, which is absent without its source', async () => {
    const app = serve({ fearGreed: () => Promise.reject(new Error('alternative.me answers 503.')) }, new Down({ now: () => SIMULATED_NOW, tickMs: 0 }));
    const said = async (url: string) => {
      const answer = await app.inject(url);
      return [answer.statusCode, answer.json().error];
    };
    expect(await said(`${API.scanner}?scan=TOP_PERC_GAIN&market=US`)).toEqual([503, 'scanner cut']);
    expect(await said(`${API.marketContext}?symbol=AIR`)).toEqual([503, 'IBKR does not answer']);
    expect(await said(API.fearGreed)).toEqual([503, 'alternative.me answers 503.']);
    expect((await serve().inject(API.fearGreed)).statusCode).toBe(404);
    const points = [{ time: 0, value: 30 }];
    expect((await serve({ fearGreed: async () => points }).inject(API.fearGreed)).json()).toEqual(points);
  });
});

describe('watchlists, when something is missing or fails', () => {
  class Unreliable extends IbkrDouble {
    override async searchSymbols(): Promise<SymbolMatch[]> {
      throw new Error('IBKR does not answer');
    }
    override async follow(item: WatchItem): Promise<Instrument> {
      if (item.symbol === 'MC') throw new Error('Contract not found');
      return super.follow(item);
    }
  }
  const setUp = async () => {
    const app = serve({}, new Unreliable({ now: () => SIMULATED_NOW, tickMs: 0 }));
    await app.inject({ method: 'POST', url: API.watchlists, payload: { name: 'First' } });
    const state = (await app.inject(API.watchlists)).json<WatchlistsState>();
    return { app, id: state.watchlists[0]!.id };
  };

  it('says the search failed, refuses a bad query, and answers 404 for every route on a missing list or section', async () => {
    const { app, id } = await setUp();
    const search = await app.inject(`${API.symbols}?q=AIR`);
    expect(search.statusCode).toBe(503);
    expect(search.json().error).toMatch(/Search failed: IBKR does not answer/);
    expect((await app.inject(API.symbols)).statusCode).toBe(400);
    const missing = `${API.watchlists}/nope`;
    expect((await app.inject({ method: 'PATCH', url: missing, payload: { name: 'X' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `${API.watchlists}/${id}`, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: missing })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${missing}/items`, payload: { symbol: 'AIR', currency: 'EUR', exchange: 'Euronext' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: '' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: `${missing}/items/AIR` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `${missing}/items`, payload: { rows: [] } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${missing}/sections`, payload: { title: 'Tech' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PATCH', url: `${API.watchlists}/${id}/sections/nope`, payload: { title: 'Tech' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}/sections/nope` })).statusCode).toBe(404);
  });

  it('says why the broker would not follow a stock, refuses a second listing of one followed, and frees a list deleted', async () => {
    const { app, id } = await setUp();
    const refused = await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'MC', currency: 'EUR', exchange: 'Euronext' } });
    expect(refused.statusCode).toBe(503);
    expect(refused.json().error).toBe('Contract not found');
    const followed = await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'TTE', currency: 'EUR', exchange: 'Euronext' } });
    expect(followed.statusCode).toBe(201);
    const other = await app.inject({ method: 'POST', url: `${API.watchlists}/${id}/items`, payload: { symbol: 'TTE', currency: 'EUR', exchange: 'IBIS' } });
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toMatch(/already followed on Euronext/);

    await app.inject({ method: 'POST', url: API.watchlists, payload: { name: 'Second' } });
    const deleted = (await app.inject({ method: 'DELETE', url: `${API.watchlists}/${id}` })).json<WatchlistsState>();
    expect(deleted.watchlists.map((l) => l.name)).toEqual(['Second']);
    // TTE in no list any more, nor held: no longer followed.
    expect(deleted.instruments.some((i) => i.symbol === 'TTE')).toBe(false);
  });

  it('follows a stock a scan found, and says which it cannot: one the broker refuses, one no scan found', async () => {
    class Scanned extends Unreliable {
      override async scan(): Promise<ScanRow[]> {
        return ['TTE', 'MC'].map((symbol, i) => ({ rank: i + 1, symbol, name: symbol, currency: 'EUR', exchange: 'Euronext' }));
      }
    }
    const app = serve({}, new Scanned({ now: () => SIMULATED_NOW, tickMs: 0 }));
    const follow = async (symbol: string) => app.inject({ method: 'POST', url: `${API.scanner}/follow`, payload: { symbol } });
    expect((await app.inject(`${API.scanner}?scan=MOST_ACTIVE&market=PARIS`)).json()).toHaveLength(2);
    const followed = await follow('TTE');
    expect(followed.json<WatchlistsState>().instruments.map((i) => i.symbol)).toContain('TTE');
    const refused = await follow('MC');
    expect([refused.statusCode, refused.json().error]).toEqual([503, 'Contract not found']);
    expect((await follow('ZZZ')).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${API.scanner}/follow`, payload: {} })).statusCode).toBe(400);
  });

  it('says in English why it refuses', async () => {
    const { app } = await setUp();
    const said = async (url: string, method: 'GET' | 'DELETE') => (await app.inject({ method, url })).json().error;
    expect(await said(`${API.symbols}?q=AIR`, 'GET')).toBe('Search failed: IBKR does not answer');
    expect(await said(`${API.watchlists}/nope`, 'DELETE')).toBe('List not found.');
    expect(await said(`${API.watchlists}/nope/sections/nope`, 'DELETE')).toBe('Section not found.');
  });
});
