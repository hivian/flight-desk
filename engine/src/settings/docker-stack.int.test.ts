import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { CoachingNote } from '../../../shared/schemas.ts';
import { createCoachingStore } from '../coaching/coaching-store.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { openDatabase } from '../db/database.ts';
import { checkAnthropicKey, createDockerStack, HERMES_ROUTES, journalHermesSetup, type StackOptions } from './docker-stack.ts';
import { createHermesSettings } from './hermes-settings.ts';

const ROUTES_DIR = join(import.meta.dirname, '..', '..', '..', 'hermes', 'prompts', 'routes');
const CONTAINERS = { paperGateway: 'fd-ib-gateway-1', hermes: 'fd-hermes-1', hermesSetup: 'fd-hermes-setup-1' };

const LOGGED_IN = '2026-12-24 18:00:40:120 IBC: Login has completed';
const REFUSED = '2026-12-24 18:00:20:001 IBC: detected dialog entitled: Login failed; event=Opened';
const ELSEWHERE = '2026-12-24 18:00:20:001 IBC: detected dialog entitled: Existing session detected; event=Opened';
const NOT_TAKEN = '2026-12-24 20:14:55:363 IBC: detected dialog entitled: Gateway; event=Opened\n2026-12-24 20:14:55:379 IBC: GATEWAY';
const LOGIN = { login: 'trader42', password: ' pass word ' };

function stack(options: Partial<StackOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-'));
  const calls: string[] = [];
  const states: { status: string; exitCode: number }[] = [];
  // What the gateway's log says, read after read.
  const logs: string[] = [];
  const spans: (string | undefined)[] = [];
  const docker = {
    logs: async (_: string, since?: string) => (spans.push(since), logs.shift() ?? LOGGED_IN),
    restart: async (name: string) => void calls.push(`restart ${name}`),
    state: async (name: string) => {
      calls.push(`state ${name}`);
      return states.shift() ?? { status: 'exited', exitCode: 0 };
    },
  };
  const made = createDockerStack({ dir, docker, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644/', mcpPort: 8652, log: () => undefined, sleep: async () => undefined, hermesAnswers: async () => true, ...options });
  return { dir, calls, states, logs, spans, stack: made };
}

describe('the desk run by Docker Compose', () => {
  it('makes its internal secrets once, readable by their owner alone', () => {
    const { dir, stack: first } = stack();
    const again = createDockerStack({ dir, docker: null, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644', mcpPort: 8652, log: () => undefined });
    expect(again.hermesApiKey).toBe(first.hermesApiKey);
    expect(readFileSync(first.vncPasswordFile, 'utf8').trim()).toHaveLength(8);
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o777, name).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual(['hermes_api_key', 'mcp_token', 'route_flight-desk-analyst', 'route_flight-desk-coach', 'route_flight-desk-trader', 'vnc_password']);
  });

  it('leaves no Discord token of a desk from before the webhook', () => {
    const { dir, stack: made } = stack();
    writeFileSync(join(dir, 'discord_bot_token'), 'an-old-token\n');
    const again = createDockerStack({ dir, docker: null, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644', mcpPort: 8652, log: () => undefined });
    expect(readdirSync(dir)).not.toContain('discord_bot_token');
    expect(again.hermesApiKey).toBe(made.hermesApiKey);
  });

  it('names Hermes’ routes as their files do, with the profile each runs on', () => {
    for (const { hook, profile } of Object.values(HERMES_ROUTES)) {
      const header = readFileSync(join(ROUTES_DIR, `${hook}.md`), 'utf8').split('\n\n')[0]!;
      expect(/^profile: *(\S+)$/m.exec(header)?.[1] ?? null, hook).toBe(profile);
    }
  });

  it('wires the desk’s Hermes settings once, and leaves a route turned off in the page off', () => {
    const { dir, stack: made } = stack();
    const settings = createHermesSettings(openDatabase(':memory:'), () => 1000);
    expect(made.adopt(settings, '172.20.0.3')).toBe(true);
    const stored = settings.current();
    expect(stored.mcp).toMatchObject({ enabled: true, host: '172.20.0.3', port: 8652 });
    expect(settings.tokenMatches(readFileSync(join(dir, 'mcp_token'), 'utf8').trim())).toBe(true);
    expect(stored.analyses).toEqual({ enabled: true, url: 'http://hermes:8644/p/analyst/webhooks/flight-desk-analyst', secret: readFileSync(join(dir, 'route_flight-desk-analyst'), 'utf8').trim() });
    expect(stored.reviews.enabled).toBe(true);
    expect(made.adopt(settings, '172.20.0.3')).toBe(false);
    settings.change({ mcpEnabled: true, mcpHost: '172.20.0.3', mcpPort: 8652, reviews: { enabled: false, url: stored.reviews.url } });
    expect(made.adopt(settings, '172.20.0.4')).toBe(true);
    expect(settings.current().reviews.enabled).toBe(false);
    expect(settings.current().mcp.host).toBe('172.20.0.4');
  });

  it('logs the paper gateway in with the login given, restarting it, and says once IBKR took it', async () => {
    const { dir, calls, logs, stack: made } = stack();
    expect(made.status().ibkr).toEqual({ configured: false, login: null, state: 'ready', error: null });
    logs.push('', '2026-12-24 18:00:20:001 IBC: Login attempt: 1');
    made.setIbkr(LOGIN);
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe(' pass word \n');
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42', state: 'applying', error: null });
    await made.settled();
    expect(logs).toEqual([]);
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42', state: 'ready', error: null });
    expect(calls).toEqual(['restart fd-ib-gateway-1']);
  });

  it('takes off a login IBKR refuses, so that the gateway does not try it again, and says so', async () => {
    const { dir, calls, logs, stack: made } = stack();
    logs.push('', '2026-12-24 18:00:20:001 IBC: detected dialog entitled: Login failed; event=Opened');
    made.setIbkr(LOGIN);
    await made.settled();
    expect(made.status().ibkr).toEqual({ configured: false, login: null, state: 'failed', error: expect.stringContaining('IBKR refuses this login') });
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe('');
    // Restarted once more: back to waiting for a login.
    expect(calls).toEqual(['restart fd-ib-gateway-1', 'restart fd-ib-gateway-1']);
  });

  it.each([
    ['that the user is logged in elsewhere', ELSEWHERE, 'already logged in elsewhere'],
    ['that IBKR did not take the login, for whichever reason', NOT_TAKEN, 'IBKR did not take this login'],
  ])('says at once %s, and keeps the login, maybe right', async (_, said, error) => {
    const { calls, logs, stack: made } = stack();
    logs.push('', said);
    made.setIbkr(LOGIN);
    await made.settled();
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42', state: 'failed', error: expect.stringContaining(error) });
    expect(calls).toEqual(['restart fd-ib-gateway-1']);
  });

  // The engine restarted (an update): the login it finds is not taken for good, its gateway's log says where it stands.
  it.each([
    ['taken', LOGGED_IN, { configured: true, login: 'trader42', state: 'ready', error: null }, []],
    ['in use elsewhere', ELSEWHERE, { configured: true, login: 'trader42', state: 'failed', error: expect.stringContaining('already logged in elsewhere') }, []],
    ['refused', REFUSED, { configured: false, login: null, state: 'failed', error: expect.stringContaining('IBKR refuses this login') }, ['restart fd-ib-gateway-1']],
    // Nothing said for five minutes, nothing claimed: the account says why it does not open.
    ['without an answer', '', { configured: true, login: 'trader42', state: 'ready', error: null }, []],
  ])('finds again, once restarted, a login %s', async (_, said, expected, restarts) => {
    const { dir, stack: before } = stack();
    before.setIbkr(LOGIN);
    await before.settled();
    let clock = 0;
    const calls: string[] = [];
    let reads = 0;
    const docker = {
      restart: async (name: string) => void calls.push(`restart ${name}`),
      state: async () => ({ status: 'exited', exitCode: 0 }),
      // The Docker API may start after the desk.
      logs: async () => {
        if (reads++ === 0) throw new Error('fetch failed');
        return said;
      },
    };
    const again = createDockerStack({ dir, docker, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644', mcpPort: 8652, log: () => undefined, now: () => clock, sleep: async () => void (clock += 100_000) });
    expect(again.status().ibkr.state).toBe('applying');
    await again.settled();
    expect(again.status().ibkr).toEqual(expected);
    expect(calls).toEqual(restarts);
  });

  it('keeps a login IBKR does not answer, and says so after five minutes', async () => {
    let clock = 0;
    const { logs, stack: made } = stack({ now: () => clock, sleep: async () => void (clock += 100_000) });
    logs.push(...Array<string>(5).fill(''));
    made.setIbkr(LOGIN);
    await made.settled();
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42', state: 'failed', error: expect.stringContaining('after five minutes') });
  });

  it('follows the last login given alone: one refused late does not take its successor off', async () => {
    let reads = 0;
    const { stack: made } = stack({
      docker: {
        restart: async () => undefined,
        state: async () => ({ status: 'exited', exitCode: 0 }),
        // The right login given while the wrong one's refusal is being read.
        logs: async () => {
          if (reads++ > 0) return LOGGED_IN;
          made.setIbkr(LOGIN);
          return '2026-12-24 18:00:20:001 IBC: detected dialog entitled: Login failed; event=Opened';
        },
      },
    });
    made.setIbkr({ login: 'mistyped', password: 'x' });
    await made.settled();
    await made.settled();
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42', state: 'ready', error: null });
  });

  it('applies Hermes’ keys: its setup run again to its end, then Hermes restarted', async () => {
    const { dir, calls, states, stack: made } = stack();
    states.push({ status: 'running', exitCode: 0 }, { status: 'exited', exitCode: 0 });
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    expect(made.status().hermes).toEqual({ configured: true, otherModel: null, state: 'applying', error: null });
    await made.settled();
    expect(calls).toEqual(['restart fd-hermes-setup-1', 'state fd-hermes-setup-1', 'state fd-hermes-setup-1', 'restart fd-hermes-1']);
    expect(made.status().hermes.state).toBe('ready');
    expect(readFileSync(join(dir, 'anthropic_api_key'), 'utf8')).toBe('sk-ant-api03-abcdefghij\n');
  });

  it('names a model set by hand, its files gone once a Claude key is given', async () => {
    const { dir, stack: made } = stack();
    const byHand = { model_provider: 'custom', model_name: 'qwen3:32b', model_key: 'abcd', model_url: 'http://host.docker.internal:11434/v1' };
    for (const [name, value] of Object.entries(byHand)) writeFileSync(join(dir, name), `${value}\n`);
    expect(made.status().hermes).toMatchObject({ configured: true, otherModel: 'custom · qwen3:32b' });
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    expect(made.status().hermes).toMatchObject({ configured: true, otherModel: null });
    for (const name of Object.keys(byHand)) expect(readFileSync(join(dir, name), 'utf8'), name).toBe('');
  });

  it('tries a Claude key on Anthropic, and says what is wrong with it', async () => {
    const asked: [string, RequestInit][] = [];
    const answering = (answer: () => Response | Promise<Response>) => (async (url: string, init: RequestInit) => {
      asked.push([url, init]);
      return answer();
    }) as unknown as typeof fetch;
    await checkAnthropicKey('sk-ant-api03-abcdefghij', answering(() => new Response('{}')));
    expect(asked[0]![0]).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect(asked[0]![1].headers).toMatchObject({ authorization: 'Bearer sk-ant-api03-abcdefghij' });
    await expect(checkAnthropicKey('sk-ant-api03-abcdefghij', answering(() => new Response('{}', { status: 401 })))).rejects.toThrow('Anthropic refuses this key: check that it is copied whole, and neither expired nor deleted.');
    await expect(checkAnthropicKey('sk-ant-api03-abcdefghij', answering(() => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 })))).rejects.toThrow('529, key not checked: Overloaded');
    const unscoped = { type: 'error', error: { type: 'invalid_request_error', message: 'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header.' } };
    await expect(checkAnthropicKey('sk-ant-api03-abcdefghij', answering(() => Response.json(unscoped, { status: 400 })))).rejects.toThrow('the whole organization');
    await expect(checkAnthropicKey('sk-ant-api03-abcdefghij', answering(() => Promise.reject(new Error('no network'))))).rejects.toThrow('no network');
  });

  it('says Hermes’ setup failed, and leaves Hermes as it was', async () => {
    const { calls, states, stack: made } = stack();
    states.push({ status: 'exited', exitCode: 1 });
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    expect(made.status().hermes).toMatchObject({ state: 'failed', error: expect.stringContaining('hermes-setup') });
    expect(calls).not.toContain('restart fd-hermes-1');
  });

  it('tells the desk open how the setup ended, once Hermes answers', async () => {
    let clock = 0;
    const silent = [false, false, true];
    const { states, stack: made } = stack({ now: () => clock, sleep: async () => void (clock += 1_000), hermesAnswers: async () => silent.shift() ?? false });
    const told: (string | null)[] = [];
    made.onHermes((error) => told.push(error));
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    expect([silent, told, made.status().hermes.state]).toEqual([[], [null], 'ready']);
    // Restarted, never back.
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    expect(told[1]).toContain('does not answer');
    expect(made.status().hermes.state).toBe('failed');
    // No desk open as it ends (the account being changed): kept for the next one, told once.
    made.onHermes(null);
    states.push({ status: 'exited', exitCode: 1 });
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    expect(told).toHaveLength(2);
    made.onHermes((error) => told.push(error));
    made.onHermes((error) => told.push(error));
    expect(told.slice(2)).toEqual([expect.stringContaining('setup failed (code 1)')]);
  });

  it('tells it too when the engine restarted in the middle of the setup, and once', async () => {
    const { dir, stack: before } = stack({ hermesAnswers: () => new Promise(() => undefined) });
    before.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    const start = () => {
      const calls: string[] = [];
      const docker = { logs: async () => '', restart: async (name: string) => void calls.push(name), state: async () => ({ status: 'exited', exitCode: 0 }) };
      const again = createDockerStack({ dir, docker, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644', mcpPort: 8652, log: () => undefined, hermesAnswers: async () => true });
      const told: (string | null)[] = [];
      again.onHermes((error) => told.push(error));
      return { again, calls, told };
    };
    const { again, calls, told } = start();
    expect(again.status().hermes.state).toBe('applying');
    await again.settled();
    // The setup under way is waited for, not run again.
    expect([calls, told]).toEqual([['fd-hermes-1'], [null]]);
    const later = start();
    await later.again.settled();
    expect([later.again.status().hermes.state, later.calls, later.told]).toEqual(['ready', [], []]);
  });

  it('keeps in the journal how the setup ended', async () => {
    const { states, stack: made } = stack();
    const coaching = createCoachingStore(openDatabase(':memory:'));
    const pushed: CoachingNote[] = [];
    journalHermesSetup(made, coaching, (note) => pushed.push(note), () => 1000);
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    states.push({ status: 'exited', exitCode: 1 });
    made.setHermes({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    await made.settled();
    expect(pushed.map(({ body }) => body)).toEqual(['Hermes is set up and ready.', expect.stringMatching(/^Hermes could not be set up\. Hermes' setup failed \(code 1\)/)]);
    expect(coaching.notes(10).toReversed()).toEqual(pushed);
    expect(coaching.read().unread).toBe(2);
  });

  // Hermes reads the web: he must not reach the API that takes orders (found open on 24 Dec. 2026).
  it('leaves the gateways on a network Hermes is not on', () => {
    const compose = readFileSync(join(ROUTES_DIR, '..', '..', '..', 'docker-compose.yml'), 'utf8');
    const blockOf = (name: string) => new RegExp(`^( *)${name}:.*\\n(?:\\1 +.*\\n|\\n)*`, 'm').exec(compose)![0];
    expect(blockOf('x-gateway')).toContain('  networks:\n    - brokers\n');
    for (const gateway of ['ib-gateway', 'ib-gateway-live']) {
      expect(blockOf(gateway)).toContain('<<: *gateway\n');
      expect(blockOf(gateway)).not.toContain('networks:');
    }
    for (const his of ['x-hermes', 'hermes', 'hermes-setup']) expect(blockOf(his)).not.toMatch(/networks:|brokers/);
    expect(blockOf('desk')).toContain('desk-mcp');
  });

  it('tries again a login kept, takes it off, or sees it taken since', async () => {
    const { dir, calls, logs, spans, stack: made } = stack();
    expect(made.retryIbkr()).toBe(false);
    logs.push('', NOT_TAKEN);
    made.setIbkr(LOGIN);
    await made.settled();
    logs.push(NOT_TAKEN);
    await made.recheckIbkr();
    expect(made.status().ibkr.state).toBe('failed');
    // The gateway tried again by itself: seen as the page asks.
    logs.push(LOGGED_IN);
    await made.recheckIbkr();
    // Its log since its restart alone: what comes before is another login's.
    expect(spans.at(-1)).toMatch(/^\d+s$/);
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42', state: 'ready', error: null });
    // Taken, never tried again: that would log its gateway out.
    expect(made.retryIbkr()).toBe(false);
    logs.push('', NOT_TAKEN);
    made.setIbkr(LOGIN);
    await made.settled();
    logs.push('', NOT_TAKEN);
    expect(made.retryIbkr()).toBe(true);
    expect(made.status().ibkr.state).toBe('applying');
    // Once at a time: IBKR locks an account after a few refusals.
    expect(made.retryIbkr()).toBe(false);
    await made.settled();
    expect(made.status().ibkr.state).toBe('failed');
    await made.forgetIbkr();
    expect(made.status().ibkr).toEqual({ configured: false, login: null, state: 'ready', error: null });
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe('');
    expect(calls).toEqual(Array(4).fill('restart fd-ib-gateway-1'));
  });

  // Docker away: the gateway stays on the login before.
  it('takes no older login’s answer for one its gateway did not restart on, and keeps one it could not take off', async () => {
    let away = false;
    const spans: (string | undefined)[] = [];
    const docker = {
      restart: async () => {
        if (away) throw new Error('fetch failed');
      },
      state: async () => ({ status: 'exited', exitCode: 0 }),
      logs: async (_: string, since?: string) => (spans.push(since), LOGGED_IN),
    };
    const { dir, stack: made } = stack({ docker });
    made.setIbkr(LOGIN);
    await made.settled();
    away = true;
    made.setIbkr({ login: 'other', password: 'x' });
    await made.settled();
    await made.recheckIbkr();
    expect(made.status().ibkr).toEqual({ configured: true, login: 'other', state: 'failed', error: 'fetch failed' });
    expect(spans).toEqual([expect.stringMatching(/^\d+s$/)]);

    const app = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false, stack: made });
    const refused = await app.inject({ method: 'DELETE', url: API.stackIbkr });
    expect([refused.statusCode, refused.json().error]).toEqual([503, expect.stringContaining('Login not removed')]);
    expect(made.status().ibkr).toEqual({ configured: true, login: 'other', state: 'failed', error: expect.stringContaining('Login not removed') });
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe('x\n');
    // Asked by two pages at once: one removal, the login still kept when it fails.
    expect((await Promise.allSettled([made.forgetIbkr(), made.forgetIbkr()])).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe('x\n');
    away = false;
    expect((await app.inject({ method: 'DELETE', url: API.stackIbkr })).json().ibkr).toEqual({ configured: false, login: null, state: 'ready', error: null });
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe('');
  });

  it('takes the credentials from the page, refuses them malformed, and never sends them back', async () => {
    const { calls, stack: made } = stack();
    const checkAnthropic = async (key: string) => {
      if (key.endsWith('wrong')) throw new Error('refused');
    };
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false, stack: made, checkAnthropic });
    expect((await app.inject({ method: 'PUT', url: API.stackIbkr, payload: { login: 'two words', password: 'x' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: API.stackIbkr, payload: { login: 'ada42', password: 'line\nbreak' } })).statusCode).toBe(400);
    const given = await app.inject({ method: 'PUT', url: API.stackIbkr, payload: { login: 'ada42', password: 'secret pass' } });
    expect(given.json().ibkr).toEqual({ configured: true, login: 'ada42', state: 'applying', error: null });
    expect(calls).toEqual(['restart fd-ib-gateway-1']);
    // Only a login that failed is tried again.
    expect((await app.inject({ method: 'POST', url: API.stackIbkr, payload: {} })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: API.stackIbkr })).json().ibkr).toEqual({ configured: false, login: null, state: 'ready', error: null });
    expect((await app.inject({ method: 'PUT', url: API.stackHermes, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: API.stackHermes, payload: { anthropicKey: 'two words' } })).statusCode).toBe(400);
    // A key Anthropic refuses is never kept.
    const refused = await app.inject({ method: 'PUT', url: API.stackHermes, payload: { anthropicKey: 'sk-ant-api03-wrong' } });
    expect([refused.statusCode, refused.json().error]).toEqual([422, 'refused']);
    expect(made.status().hermes.configured).toBe(false);
    expect((await app.inject({ method: 'PUT', url: API.stackHermes, payload: { anthropicKey: 'sk-ant-api03-abcdefghij' } })).json().hermes.state).toBe('applying');
    await made.settled();
    const read = await app.inject(API.stackSettings);
    expect(read.json().hermes).toMatchObject({ configured: true, state: 'ready' });
    expect(read.body).not.toMatch(/secret pass|sk-ant/);
    const without = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false });
    expect((await without.inject(API.stackSettings)).statusCode).toBe(404);
  });
});
