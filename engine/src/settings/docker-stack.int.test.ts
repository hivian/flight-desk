import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { openDatabase } from '../db/database.ts';
import { createDockerStack, HERMES_ROUTES, ownAddress, type StackOptions } from './docker-stack.ts';
import { createHermesSettings } from './hermes-settings.ts';

const ROUTES_DIR = join(import.meta.dirname, '..', '..', '..', 'hermes', 'prompts', 'routes');
const CONTAINERS = { paperGateway: 'fd-ib-gateway-1', hermes: 'fd-hermes-1', hermesSetup: 'fd-hermes-setup-1' };

function stack(options: Partial<StackOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-'));
  const calls: string[] = [];
  const states: { status: string; exitCode: number }[] = [];
  const docker = {
    restart: async (name: string) => void calls.push(`restart ${name}`),
    state: async (name: string) => {
      calls.push(`state ${name}`);
      return states.shift() ?? { status: 'exited', exitCode: 0 };
    },
  };
  const made = createDockerStack({ dir, docker, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644/', mcpPort: 8652, log: () => undefined, sleep: async () => undefined, ...options });
  return { dir, calls, states, stack: made };
}

describe('the desk run by Docker Compose', () => {
  it('makes its internal secrets once, readable by their owner alone', () => {
    const { dir, stack: first } = stack();
    const again = createDockerStack({ dir, docker: null, containers: CONTAINERS, hermesWebhooks: 'http://hermes:8644', mcpPort: 8652, log: () => undefined });
    expect(again.hermesApiKey).toBe(first.hermesApiKey);
    expect(readFileSync(first.vncPasswordFile, 'utf8').trim()).toHaveLength(8);
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).mode & 0o777, name).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual(['hermes_api_key', 'mcp_token', 'route_flight-desk', 'route_flight-desk-analyst', 'route_flight-desk-coach', 'route_flight-desk-trader', 'vnc_password']);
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
    expect(stored.alerts).toMatchObject({ enabled: false, url: 'http://hermes:8644/webhooks/flight-desk' });
    expect(stored.reviews.enabled).toBe(true);
    expect(made.adopt(settings, '172.20.0.3')).toBe(false);
    settings.change({ mcpEnabled: true, mcpHost: '172.20.0.3', mcpPort: 8652, alerts: { enabled: false, url: stored.alerts.url }, reviews: { enabled: false, url: stored.reviews.url } });
    expect(made.adopt(settings, '172.20.0.4')).toBe(true);
    expect(settings.current().reviews.enabled).toBe(false);
    expect(settings.current().mcp.host).toBe('172.20.0.4');
  });

  it('logs the paper gateway in with the login given, restarting it', async () => {
    const { dir, calls, stack: made } = stack();
    expect(made.status().ibkr).toEqual({ configured: false, login: null });
    await made.setIbkr({ login: 'trader42', password: ' pass word ' });
    expect(readFileSync(join(dir, 'tws_password'), 'utf8')).toBe(' pass word \n');
    expect(made.status().ibkr).toEqual({ configured: true, login: 'trader42' });
    expect(calls).toEqual(['restart fd-ib-gateway-1']);
  });

  it('applies Hermes’ keys: its setup run again to its end, then Hermes restarted', async () => {
    const { dir, calls, states, stack: made } = stack();
    states.push({ status: 'running', exitCode: 0 }, { status: 'exited', exitCode: 0 });
    made.setHermes({ model: { provider: 'anthropic', key: 'sk-ant-api03-abcdefghij' }, discord: { token: 'MTIz.abc-def_ghijklmnopqrst', users: '123456, 654321', channel: '987654321' } });
    expect(made.status().hermes).toEqual({ configured: true, provider: 'anthropic', model: null, discord: true, state: 'applying', error: null });
    await made.settled();
    expect(calls).toEqual(['restart fd-hermes-setup-1', 'state fd-hermes-setup-1', 'state fd-hermes-setup-1', 'restart fd-hermes-1']);
    expect(made.status().hermes.state).toBe('ready');
    expect(readFileSync(join(dir, 'discord_allowed_users'), 'utf8')).toBe('123456,654321\n');
    made.setHermes({ discord: null });
    await made.settled();
    expect(made.status().hermes).toMatchObject({ configured: true, discord: false });
  });

  it('runs Hermes on another provider, its files gone once back on Anthropic', async () => {
    const { dir, states, stack: made } = stack();
    const kept = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim() : '');
    states.push({ status: 'exited', exitCode: 0 }, { status: 'exited', exitCode: 0 });
    made.setHermes({ model: { provider: 'custom', model: 'qwen3:32b', url: 'http://host.docker.internal:11434/v1' } });
    await made.settled();
    expect(made.status().hermes).toMatchObject({ configured: true, provider: 'custom', model: 'qwen3:32b' });
    expect(['model_provider', 'model_name', 'model_url', 'model_key'].map(kept)).toEqual(['custom', 'qwen3:32b', 'http://host.docker.internal:11434/v1', '']);
    made.setHermes({ model: { provider: 'anthropic', key: 'sk-ant-api03-abcdefghij' } });
    await made.settled();
    expect(made.status().hermes).toMatchObject({ configured: true, provider: 'anthropic', model: null });
    expect(['model_provider', 'model_name', 'model_url', 'model_key'].map(kept)).toEqual(['', '', '', '']);
  });

  it('says Hermes’ setup failed, and leaves Hermes as it was', async () => {
    const { calls, states, stack: made } = stack();
    states.push({ status: 'exited', exitCode: 1 });
    made.setHermes({ model: { provider: 'anthropic', key: 'sk-ant-api03-abcdefghij' } });
    await made.settled();
    expect(made.status().hermes).toMatchObject({ state: 'failed', error: expect.stringContaining('hermes-setup') });
    expect(calls).not.toContain('restart fd-hermes-1');
  });

  it('listens for Hermes on its own network, not the one it shares with the Docker API alone', () => {
    const at = (address: string, netmask = '255.255.0.0', internal = false) => ({ address, netmask, family: 'IPv4' as const, internal, mac: '', cidr: null });
    const interfaces = [at('127.0.0.1', '255.0.0.0', true), at('172.20.0.3'), at('172.21.0.2')];
    expect(ownAddress('172.21.0.5', interfaces)).toBe('172.20.0.3');
    expect(ownAddress(null, interfaces)).toBeNull();
    expect(ownAddress(null, interfaces.slice(0, 2))).toBe('172.20.0.3');
  });

  it('takes the credentials from the page, refuses them malformed, and never sends them back', async () => {
    const { calls, stack: made } = stack();
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false, stack: made });
    expect((await app.inject({ method: 'PUT', url: API.stackIbkr, payload: { login: 'two words', password: 'x' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: API.stackIbkr, payload: { login: 'ada42', password: 'line\nbreak' } })).statusCode).toBe(400);
    const given = await app.inject({ method: 'PUT', url: API.stackIbkr, payload: { login: 'ada42', password: 'secret pass' } });
    expect(given.json().ibkr).toEqual({ configured: true, login: 'ada42' });
    expect(calls).toEqual(['restart fd-ib-gateway-1']);
    expect((await app.inject({ method: 'PUT', url: API.stackHermes, payload: { discord: { token: 'short', users: '1', channel: '2' } } })).statusCode).toBe(400);
    // Each provider is held to what it asks for: a key, a model, an address.
    for (const model of [{ provider: 'nobody', model: 'm', key: 'abcd' }, { provider: 'anthropic' }, { provider: 'openai-api', model: 'm' }, { provider: 'openai-api', key: 'abcd' }, { provider: 'custom', model: 'm' }, { provider: 'custom', model: 'm', url: 'file:///etc/passwd' }, { provider: 'custom', model: 'two words', url: 'http://localhost:1/v1' }]) {
      expect((await app.inject({ method: 'PUT', url: API.stackHermes, payload: { model } })).statusCode, JSON.stringify(model)).toBe(400);
    }
    expect((await app.inject({ method: 'PUT', url: API.stackHermes, payload: { model: { provider: 'anthropic', key: 'sk-ant-api03-abcdefghij' } } })).json().hermes.state).toBe('applying');
    await made.settled();
    const read = await app.inject(API.stackSettings);
    expect(read.json().hermes).toMatchObject({ configured: true, state: 'ready' });
    expect(read.body).not.toMatch(/secret pass|sk-ant/);
    const without = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false });
    expect((await without.inject(API.stackSettings)).statusCode).toBe(404);
  });
});
