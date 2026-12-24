import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { messageOf } from '../../../shared/errors.ts';
import { t } from '../../../shared/i18n.ts';
import type { HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import type { DockerApi } from '../broker/docker-api.ts';
import type { createHermesSettings } from './hermes-settings.ts';

// The desk run whole by Docker Compose (docker-compose.yml at the project's root): its secrets live in a folder shared
// with the gateways and Hermes' setup, one file each, readable by their owner alone (the same account in every
// container). The desk makes the internal ones at its first start (the gateway window's password, the MCP token, the
// key of Hermes' API, the routes' secrets) and takes the others from the page: the paper account's IBKR login, the
// model's key, Discord. Given, they are applied by restarting what reads them, through the Docker API's proxy.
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
  discordToken: 'discord_bot_token',
  discordUsers: 'discord_allowed_users',
  discordChannel: 'discord_home_channel',
} as const;
// Hermes' webhook routes, by the desk's name for each: the route file of hermes/prompts/routes and the profile it runs
// on (its `profile:`), which serves it under /p/<profile>/. Its test checks them against those files.
export const HERMES_ROUTES = {
  alerts: { hook: 'flight-desk', profile: null },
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

// The container's own address on the network it shares with Hermes, for the MCP listener: not its loopback, not the
// network it shares with the Docker API's proxy alone (`control`, an address on that network).
export function ownAddress(control: string | null, interfaces: NetworkInterfaceInfo[] = Object.values(networkInterfaces()).flat().filter((i) => i !== undefined)): string | null {
  const toNumber = (ip: string) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
  const sameNetwork = (i: NetworkInterfaceInfo, ip: string) => {
    const mask = toNumber(i.netmask);
    return (toNumber(i.address) & mask) === (toNumber(ip) & mask);
  };
  const candidates = interfaces.filter((i) => i.family === 'IPv4' && !i.internal && !(control && sameNetwork(i, control)));
  return candidates.length === 1 ? candidates[0]!.address : null;
}

type HermesSettings = ReturnType<typeof createHermesSettings>;
export type StackOptions = {
  dir: string;
  docker: Pick<DockerApi, 'restart' | 'state'> | null;
  containers: { paperGateway: string; hermes: string; hermesSetup: string };
  // Hermes' webhook listener as the desk reaches it (http://hermes:8644), and the desk's MCP listener.
  hermesWebhooks: string;
  mcpPort: number;
  log: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

export function createDockerStack({ dir, docker, containers, hermesWebhooks, mcpPort, log, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now }: StackOptions) {
  const mcpToken = made(dir, FILE.mcpToken, KEY_BYTES);
  const hermesApiKey = made(dir, FILE.hermesApiKey, KEY_BYTES);
  made(dir, FILE.vncPassword, VNC_BYTES);
  const routes = Object.fromEntries(
    ROUTE_NAMES.map((name) => {
      const { hook, profile } = HERMES_ROUTES[name];
      return [name, { url: `${hermesWebhooks.replace(/\/$/, '')}/${profile ? `p/${profile}/` : ''}webhooks/${hook}`, secret: made(dir, routeFile(name), KEY_BYTES) }];
    }),
  ) as Record<RouteName, { url: string; secret: string }>;
  let hermes: { state: StackStatus['hermes']['state']; error: string | null } = { state: 'ready', error: null };
  let applying: Promise<void> = Promise.resolve();

  // Hermes' setup run again (it writes the keys into Hermes' data), then Hermes restarted on them.
  async function applyHermes(): Promise<void> {
    if (!docker) throw new Error(t('Pas d’accès à l’API Docker : relance le conteneur hermes-setup, puis hermes.'));
    await docker.restart(containers.hermesSetup);
    const until = now() + SETUP_WAIT_MS;
    for (;;) {
      const { status, exitCode } = await docker.state(containers.hermesSetup);
      if (status === 'exited') {
        if (exitCode !== 0) throw new Error(t('La configuration de Hermes a échoué (code {code}) : docker compose logs hermes-setup', { code: exitCode }));
        break;
      }
      if (now() > until) throw new Error(t('La configuration de Hermes tourne encore après dix minutes : docker compose logs hermes-setup'));
      await sleep(SETUP_POLL_MS);
    }
    await docker.restart(containers.hermes);
  }

  return {
    vncPasswordFile: join(dir, FILE.vncPassword),
    hermesApiKey,
    // The MCP listener's address and token and the routes, as the desk's Hermes settings take them: adopted when they
    // differ, so that a route turned off in the page stays off.
    // The alert route delivers to Discord alone (its messages as written): first on only with Discord, then as the page
    // turns it.
    adopt(settings: HermesSettings, mcpHost: string): boolean {
      const stored = settings.current();
      const same = (name: RouteName) => stored[name].url === routes[name].url && stored[name].secret === routes[name].secret;
      const mcpSame = stored.mcp.enabled && stored.mcp.host === mcpHost && stored.mcp.port === mcpPort && settings.tokenMatches(mcpToken);
      if (mcpSame && ROUTE_NAMES.every(same)) return false;
      const route = (name: RouteName) => (same(name) ? { enabled: stored[name].enabled, url: stored[name].url } : { enabled: name !== 'alerts' || read(dir, FILE.discordToken) !== null, ...routes[name] });
      const outcome = settings.change({ mcpEnabled: true, mcpHost, mcpPort, alerts: route('alerts'), reviews: route('reviews'), analyses: route('analyses'), trader: route('trader') });
      if ('error' in outcome) throw new Error(outcome.error);
      if (!settings.tokenMatches(mcpToken)) settings.setToken(mcpToken);
      return true;
    },
    status(): StackStatus {
      const provider = read(dir, FILE.modelProvider);
      const otherModel = provider && [provider, read(dir, FILE.modelName)].filter(Boolean).join(' · ');
      return {
        ibkr: { configured: read(dir, FILE.ibkrPassword) !== null && read(dir, FILE.ibkrLogin) !== null, login: read(dir, FILE.ibkrLogin) },
        hermes: { configured: otherModel !== null || read(dir, FILE.anthropicKey) !== null, otherModel, discord: read(dir, FILE.discordToken) !== null, ...hermes },
      };
    },
    // The paper gateway waits for its login, then logs in with it: restarted, it takes a new one.
    async setIbkr({ login, password }: IbkrLoginChange): Promise<void> {
      write(dir, FILE.ibkrLogin, login);
      write(dir, FILE.ibkrPassword, password);
      await docker?.restart(containers.paperGateway).catch((failure: unknown) => log(`Passerelle démo non redémarrée : ${messageOf(failure)}`));
    },
    // Applied in the background: the page reads the state again.
    setHermes(change: HermesKeysChange): void {
      if (change.anthropicKey !== undefined) {
        write(dir, FILE.anthropicKey, change.anthropicKey);
        for (const name of [FILE.modelProvider, FILE.modelName, FILE.modelKey, FILE.modelUrl]) write(dir, name, '');
      }
      if (change.discord !== undefined) {
        write(dir, FILE.discordToken, change.discord?.token ?? '');
        write(dir, FILE.discordUsers, change.discord?.users.replace(/\s+/g, '') ?? '');
        write(dir, FILE.discordChannel, change.discord?.channel ?? '');
      }
      hermes = { state: 'applying', error: null };
      applying = applying.then(() =>
        applyHermes().then(
          () => {
            hermes = { state: 'ready', error: null };
          },
          (failure: unknown) => {
            hermes = { state: 'failed', error: messageOf(failure) };
            log(`Hermes non relancé : ${messageOf(failure)}`);
          },
        ),
      );
    },
    settled: () => applying,
  };
}
export type DockerStack = ReturnType<typeof createDockerStack>;

const ANTHROPIC_MODELS = 'https://api.anthropic.com/v1/models?limit=1';
const ANTHROPIC_VERSION = '2026-10-21';
const ANTHROPIC_TIMEOUT_MS = 10_000;
const AnthropicError = z.object({ error: z.object({ message: z.string() }) });
// The Claude key tried before the desk keeps it: the list of models, not a token spent. It does not say whether the
// account has credits: only a paid call would.
export async function checkAnthropicKey(key: string, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(ANTHROPIC_MODELS, { headers: { authorization: `Bearer ${key}`, 'anthropic-version': ANTHROPIC_VERSION }, signal: AbortSignal.timeout(ANTHROPIC_TIMEOUT_MS) }).catch((failure: unknown) => {
    throw new Error(t('Anthropic injoignable, clé non vérifiée : {error}', { error: messageOf(failure) }));
  });
  if (response.ok) return;
  if (response.status === 401) throw new Error(t('Anthropic refuse cette clé : vérifie qu’elle est copiée en entier, ni expirée ni supprimée.'));
  const said = AnthropicError.safeParse(await response.json().catch(() => null)).data?.error.message ?? '';
  // A key of the whole organization names a workspace at each call, which Hermes does not.
  if (response.status === 400 && said.includes('anthropic-workspace-id')) throw new Error(t('Cette clé vaut pour toute l’organisation : crées-en une limitée à un espace de travail (Scope).'));
  throw new Error(t('Anthropic a répondu {status}, clé non vérifiée : {message}', { status: response.status, message: said.slice(0, 200) }));
}

// The proxy's address, for the desk to tell its own networks apart; null when it is not resolved.
export const controlAddress = (host: string) => lookup(host, { family: 4 }).then(({ address }) => address, () => null);
