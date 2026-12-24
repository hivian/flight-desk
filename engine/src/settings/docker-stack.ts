import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { messageOf } from '../../../shared/errors.ts';
import { t } from '../../../shared/text.ts';
import { SECOND_MS } from '../../../shared/time.ts';
import type { CoachingNote, HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import type { DockerApi } from '../broker/docker-api.ts';
import { loginAnswer } from '../broker/gateway-watchdog.ts';
import type { CoachingStore } from '../coaching/coaching-store.ts';
import type { createHermesSettings } from './hermes-settings.ts';

// The desk run whole by Docker Compose (docker-compose.yml at the project's root): its secrets live in a folder shared
// with the gateways and Hermes' setup, one file each, readable by their owner alone (the same account in every
// container). The desk makes the internal ones at its first start (the gateway window's password, the MCP token, the
// key of Hermes' API, the routes' secrets) and takes the others from the page: the paper account's IBKR login, the
// model's key. Given, they are applied by restarting what reads them, through the Docker API's proxy.
const FILE = {
  ibkrLogin: 'tws_userid',
  ibkrPassword: 'tws_password',
  vncPassword: 'vnc_password',
  mcpToken: 'mcp_token',
  hermesApiKey: 'hermes_api_key',
  anthropicKey: 'anthropic_api_key',
  // Another provider than Anthropic, set by hand (docs/HERMES.md): a Claude key given in the page takes them off.
  modelProvider: 'model_provider',
  modelName: 'model_name',
  modelKey: 'model_key',
  modelUrl: 'model_url',
  // Hermes' setup the page started, there until a desk open is told how it ended: the engine may restart meanwhile.
  hermesPending: 'hermes_setup_pending',
} as const;
// Hermes' webhook routes, by the desk's name for each: the route file of hermes/prompts/routes and the profile it runs
// on (its `profile:`), which serves it under /p/<profile>/. Its test checks them against those files.
export const HERMES_ROUTES = {
  reviews: { hook: 'flight-desk-coach', profile: null },
  analyses: { hook: 'flight-desk-analyst', profile: 'analyst' },
  trader: { hook: 'flight-desk-trader', profile: 'trader' },
} as const;
type RouteName = keyof typeof HERMES_ROUTES;
const ROUTE_NAMES = Object.keys(HERMES_ROUTES) as RouteName[];
const routeFile = (name: RouteName) => `route_${HERMES_ROUTES[name].hook}`;
// IB Gateway's window takes eight characters at most.
const VNC_BYTES = 6;
const KEY_BYTES = 32;
const OWNER_ONLY = 0o600;
// Hermes' setup creates its profiles and routes, a minute or two; past this it is taken for stuck.
const SETUP_WAIT_MS = 10 * 60_000;
const SETUP_POLL_MS = 3_000;
// Restarted, Hermes answers within half a minute (24 Dec. 2026).
const HERMES_WAIT_MS = 3 * 60_000;
// IB Gateway starts, then logs in, in a minute or two; past this IBKR does not answer.
const LOGIN_WAIT_MS = 5 * 60_000;
const LOGIN_FAILED = {
  refused: 'IBKR refuses this login: check the username and the password. They are the paper account’s own, not the live one’s.',
  failed: 'IBKR did not take this login: check the username and the password, the paper account’s own. If they are right, try again later: IBKR may be down for maintenance, or still have to approve a new user.',
  inUse: 'This IBKR user is already logged in elsewhere: log out there, or use another user.',
};
const LOGIN_SILENT = 'IB Gateway has not logged in after five minutes. IBKR may be down for maintenance: docker compose logs ib-gateway';

function read(dir: string, name: string): string | null {
  const path = join(dir, name);
  const value = existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  return value === '' ? null : value;
}
// Written whole then moved in place: a reader never sees half a secret. Empty takes it off.
function write(dir: string, name: string, value: string): void {
  const path = join(dir, name);
  writeFileSync(`${path}.tmp`, value === '' ? '' : `${value}\n`, { mode: OWNER_ONLY });
  renameSync(`${path}.tmp`, path);
}
function made(dir: string, name: string, bytes: number): string {
  const kept = read(dir, name);
  if (kept) return kept;
  const value = randomBytes(bytes).toString('base64url');
  write(dir, name, value);
  return value;
}

type HermesSettings = ReturnType<typeof createHermesSettings>;
export type StackOptions = {
  dir: string;
  docker: Pick<DockerApi, 'restart' | 'state' | 'logs'> | null;
  containers: { paperGateway: string; hermes: string; hermesSetup: string };
  // Hermes' webhook listener as the desk reaches it (http://hermes:8644), and the desk's MCP listener.
  hermesWebhooks: string;
  mcpPort: number;
  log: (line: string) => void;
  hermesAnswers?: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export function createDockerStack({ dir, docker, containers, hermesWebhooks, mcpPort, log, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now, hermesAnswers = answersAt(hermesWebhooks) }: StackOptions) {
  const mcpToken = made(dir, FILE.mcpToken, KEY_BYTES);
  const hermesApiKey = made(dir, FILE.hermesApiKey, KEY_BYTES);
  made(dir, FILE.vncPassword, VNC_BYTES);
  // The Discord bot Hermes had until 24 Dec. 2026: its token is not left behind.
  for (const name of ['discord_bot_token', 'discord_allowed_users', 'discord_home_channel']) rmSync(join(dir, name), { force: true });
  const routes = Object.fromEntries(
    ROUTE_NAMES.map((name) => {
      const { hook, profile } = HERMES_ROUTES[name];
      return [name, { url: `${hermesWebhooks.replace(/\/$/, '')}/${profile ? `p/${profile}/` : ''}webhooks/${hook}`, secret: made(dir, routeFile(name), KEY_BYTES) }];
    }),
  ) as Record<RouteName, { url: string; secret: string }>;
  let hermes: { state: StackStatus['hermes']['state']; error: string | null } = { state: 'ready', error: null };
  let applying: Promise<void> = Promise.resolve();
  // How the last setup ended (null: Hermes answers), until the desk open is told.
  let ended: { error: string | null } | null = null;
  let tell: ((error: string | null) => void) | null = null;
  function tellEnded(): void {
    if (!ended || !tell) return;
    const { error } = ended;
    ended = null;
    rmSync(join(dir, FILE.hermesPending), { force: true });
    tell(error);
  }
  let ibkr: { state: StackStatus['ibkr']['state']; error: string | null } = { state: 'ready', error: null };
  let loginTry = 0;
  let loggingIn: Promise<void> = Promise.resolve();
  // The removal under way, shared by the pages that ask for it.
  let removing: { mine: number; done: Promise<void> } | undefined;
  // Since when the gateway's log speaks of the login kept: its restart on it, all of the log when the desk found it so
  // (undefined); null when it did not restart, still on the login before.
  let restartedAt: number | null | undefined;
  const answerSince = async (from?: number) =>
    loginAnswer(await docker!.logs(containers.paperGateway, from === undefined ? undefined : `${Math.ceil((now() - from) / SECOND_MS)}s`).catch(() => ''));

  // IBKR's answer in the paper gateway's log, all of it or since `from`; null when none came in five minutes.
  async function answered(current: () => boolean, from?: number): Promise<ReturnType<typeof loginAnswer>> {
    const started = now();
    while (current()) {
      const answer = await answerSince(from);
      if (answer || now() - started > LOGIN_WAIT_MS) return answer;
      await sleep(SETUP_POLL_MS);
    }
    return null;
  }
  // Refused, the login is taken off and the gateway left waiting for another: tried again on its own, a wrong one locks
  // the IBKR account. In use elsewhere, or not taken for a reason the log does not tell, it may be right, and is kept.
  async function settle(answer: ReturnType<typeof loginAnswer>): Promise<void> {
    if (answer === null || answer === 'taken') return;
    if (answer === 'refused') {
      write(dir, FILE.ibkrLogin, '');
      write(dir, FILE.ibkrPassword, '');
      await docker!.restart(containers.paperGateway);
    }
    throw new Error(LOGIN_FAILED[answer]);
  }

  async function forget(mine: number): Promise<void> {
    const kept = [FILE.ibkrLogin, FILE.ibkrPassword].filter((name) => read(dir, name) !== null).map((name) => [name, readFileSync(join(dir, name), 'utf8').replace(/\n$/, '')] as const);
    for (const [name] of kept) write(dir, name, '');
    try {
      await docker?.restart(containers.paperGateway);
    } catch (failure) {
      const error = t('Login not removed, IB Gateway did not restart ({error}). Try Remove again in a moment.', { error: messageOf(failure) });
      if (mine === loginTry) {
        for (const [name, value] of kept) write(dir, name, value);
        restartedAt = null;
        ibkr = { state: 'failed', error };
      }
      throw new Error(error, { cause: failure });
    }
    if (mine === loginTry) ibkr = { state: 'ready', error: null };
  }

  // The paper gateway restarted on the login just given.
  async function logIn(current: () => boolean): Promise<void> {
    if (!docker) return;
    restartedAt = null;
    await docker.restart(containers.paperGateway);
    if (!current()) return;
    restartedAt = now();
    const answer = await answered(current, restartedAt);
    if (!current()) return;
    if (answer === null) throw new Error(LOGIN_SILENT);
    await settle(answer);
  }
  // Followed in the background, the page reading the state again; another login given meanwhile takes this one's place.
  function follow(login: (current: () => boolean) => Promise<void>): void {
    const mine = ++loginTry;
    const current = () => mine === loginTry;
    ibkr = { state: 'applying', error: null };
    loggingIn = login(current).then(
      () => {
        if (current()) ibkr = { state: 'ready', error: null };
      },
      (failure: unknown) => {
        if (current()) ibkr = { state: 'failed', error: messageOf(failure) };
        log(`Paper account not logged in: ${messageOf(failure)}`);
      },
    );
  }
  const loginKept = () => read(dir, FILE.ibkrPassword) !== null && read(dir, FILE.ibkrLogin) !== null;
  // The engine restarted: where the login it keeps stands is in the gateway's log.
  if (docker && loginKept()) follow(async (current) => {
    const answer = await answered(current);
    if (current()) await settle(answer);
  });

  // Hermes' setup run again (it writes the keys into Hermes' data), or the one under way waited for, then Hermes
  // restarted on them: done once he answers.
  async function applyHermes(underWay: boolean): Promise<void> {
    if (!docker) throw new Error('No access to the Docker API: restart the hermes-setup container, then hermes.');
    if (!underWay) await docker.restart(containers.hermesSetup);
    const until = now() + SETUP_WAIT_MS;
    for (;;) {
      const { status, exitCode } = await docker.state(containers.hermesSetup);
      if (status === 'exited') {
        if (exitCode !== 0) throw new Error(t("Hermes' setup failed (code {code}): docker compose logs hermes-setup", { code: exitCode }));
        break;
      }
      if (now() > until) throw new Error("Hermes' setup is still running after ten minutes: docker compose logs hermes-setup");
      await sleep(SETUP_POLL_MS);
    }
    await docker.restart(containers.hermes);
    const back = now() + HERMES_WAIT_MS;
    while (!(await hermesAnswers())) {
      if (now() > back) throw new Error('Hermes does not answer since he restarted: docker compose logs hermes');
      await sleep(SETUP_POLL_MS);
    }
  }
  // In the background, one after the other: the page reads the state again.
  function setUpHermes(underWay = false): void {
    hermes = { state: 'applying', error: null };
    applying = applying.then(() =>
      applyHermes(underWay).then(
        () => {
          hermes = { state: 'ready', error: null };
        },
        (failure: unknown) => {
          hermes = { state: 'failed', error: messageOf(failure) };
          log(`Hermes not set up: ${messageOf(failure)}`);
        },
      ),
    ).then(() => {
      ended = { error: hermes.error };
      tellEnded();
    });
  }
  if (docker && read(dir, FILE.hermesPending)) setUpHermes(true);

  return {
    vncPasswordFile: join(dir, FILE.vncPassword),
    hermesApiKey,
    // The MCP listener's address and token and the routes, as the desk's Hermes settings take them: adopted when they
    // differ, so that a route turned off in the page stays off.
    adopt(settings: HermesSettings, mcpHost: string): boolean {
      const stored = settings.current();
      const same = (name: RouteName) => stored[name].url === routes[name].url && stored[name].secret === routes[name].secret;
      const mcpSame = stored.mcp.enabled && stored.mcp.host === mcpHost && stored.mcp.port === mcpPort && settings.tokenMatches(mcpToken);
      if (mcpSame && ROUTE_NAMES.every(same)) return false;
      const route = (name: RouteName) => (same(name) ? { enabled: stored[name].enabled, url: stored[name].url } : { enabled: true, ...routes[name] });
      const outcome = settings.change({ mcpEnabled: true, mcpHost, mcpPort, reviews: route('reviews'), analyses: route('analyses'), trader: route('trader') });
      if ('error' in outcome) throw new Error(outcome.error);
      if (!settings.tokenMatches(mcpToken)) settings.setToken(mcpToken);
      return true;
    },
    status(): StackStatus {
      const provider = read(dir, FILE.modelProvider);
      const otherModel = provider && [provider, read(dir, FILE.modelName)].filter(Boolean).join(' · ');
      return {
        ibkr: { configured: loginKept(), login: read(dir, FILE.ibkrLogin), ...ibkr },
        hermes: { configured: otherModel !== null || read(dir, FILE.anthropicKey) !== null, otherModel, ...hermes },
      };
    },
    // The paper gateway waits for its login, then logs in with it: restarted, it takes a new one.
    setIbkr({ login, password }: IbkrLoginChange): void {
      write(dir, FILE.ibkrLogin, login);
      write(dir, FILE.ibkrPassword, password);
      follow(logIn);
    },
    // The login kept, tried once more after a failure: never one IBKR took, whose gateway a restart would log out.
    retryIbkr(): boolean {
      if (!loginKept() || ibkr.state !== 'failed') return false;
      follow(logIn);
      return true;
    },
    // The login taken off: the gateway, restarted, waits for another. Not restarted, it is still on it: the login is
    // put back, for the page to say so and to take it off again.
    forgetIbkr(): Promise<void> {
      if (removing?.mine === loginTry) return removing.done;
      const mine = ++loginTry;
      const done = forget(mine).finally(() => {
        if (removing?.mine === mine) removing = undefined;
      });
      removing = { mine, done };
      return done;
    },
    // Not taken when the desk last looked, it may have been since (the gateway tries again each day).
    async recheckIbkr(): Promise<void> {
      if (!docker || ibkr.state !== 'failed' || !loginKept() || restartedAt === null) return;
      const mine = loginTry;
      const answer = await answerSince(restartedAt);
      if (answer === 'taken' && mine === loginTry) ibkr = { state: 'ready', error: null };
    },
    // Applied in the background: the page reads the state again.
    setHermes(change: HermesKeysChange): void {
      write(dir, FILE.anthropicKey, change.anthropicKey);
      for (const name of [FILE.modelProvider, FILE.modelName, FILE.modelKey, FILE.modelUrl]) write(dir, name, '');
      write(dir, FILE.hermesPending, 'yes');
      setUpHermes();
    },
    // The desk open, to be told how a setup ends, or ended while none was; null once it closes.
    onHermes(listener: ((error: string | null) => void) | null): void {
      tell = listener;
      tellEnded();
    },
    settled: () => Promise.all([applying, loggingIn]),
  };
}
export type DockerStack = ReturnType<typeof createDockerStack>;

// Hermes' webhook listener up: he is started, his routes read.
const answersAt = (webhooks: string) => () => fetch(`${webhooks.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(SETUP_POLL_MS) }).then(({ ok }) => ok, () => false);

// Kept in the journal of the account open, as a note: how the setup of Hermes the trader started ended.
export function journalHermesSetup(stack: Pick<DockerStack, 'onHermes'>, coaching: Pick<CoachingStore, 'recordNote'>, onNote: (note: CoachingNote) => void, now: () => number): void {
  stack.onHermes((error) => {
    const body = error ? t('Hermes could not be set up. {error}', { error }) : 'Hermes is set up and ready.';
    const writtenAt = now();
    onNote({ id: coaching.recordNote('note', body, writtenAt), kind: 'note', body, writtenAt, symbol: null });
  });
}

const ANTHROPIC_MODELS = 'https://api.anthropic.com/v1/models?limit=1';
const ANTHROPIC_VERSION = '2026-10-21';
const CHECK_TIMEOUT_MS = 10_000;
const AnthropicError = z.object({ error: z.object({ message: z.string() }) });
// The Claude key tried before the desk keeps it: the list of models, not a token spent. It does not say whether the
// account has credits: only a paid call would.
export async function checkAnthropicKey(key: string, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(ANTHROPIC_MODELS, { headers: { authorization: `Bearer ${key}`, 'anthropic-version': ANTHROPIC_VERSION }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) }).catch((failure: unknown) => {
    throw new Error(t('Anthropic unreachable, key not checked: {error}', { error: messageOf(failure) }));
  });
  if (response.ok) return;
  if (response.status === 401) throw new Error('Anthropic refuses this key: check that it is copied whole, and neither expired nor deleted.');
  const said = AnthropicError.safeParse(await response.json().catch(() => null)).data?.error.message ?? '';
  // A key of the whole organization names a workspace at each call, which Hermes does not.
  if (response.status === 400 && said.includes('anthropic-workspace-id')) throw new Error('This key covers the whole organization: create one limited to a single workspace (Scope).');
  throw new Error(t('Anthropic answered {status}, key not checked: {message}', { status: response.status, message: said.slice(0, 200) }));
}

// The desk's own address on the network it shares with Hermes, for its MCP listener to answer there alone: the name
// docker-compose.yml gives it on that network. Null when it is not resolved.
export const mcpAddress = () => lookup('desk-mcp', { family: 4 }).then(({ address }) => address, () => null);
