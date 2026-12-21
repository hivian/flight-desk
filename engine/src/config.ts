import { networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const PROJECT_ROOT = new URL('../../', import.meta.url);

const unsetWhenEmpty = (value: unknown) => (value === '' ? undefined : value);
const text = (fallback: string) => z.preprocess(unsetWhenEmpty, z.string().trim().min(1).default(fallback));
const MAX_PORT = 65_535;
const port = (fallback: number) => z.preprocess(unsetWhenEmpty, z.coerce.number().int().min(1).max(MAX_PORT).default(fallback));
const address = (fallback: string) =>
  z.preprocess(
    unsetWhenEmpty,
    z
      .string()
      .default(fallback)
      .transform((value, context) => {
        const [, host, at] = /^(.+):(\d+)$/.exec(value.trim()) ?? [];
        if (host && Number(at) >= 1 && Number(at) <= MAX_PORT) return { host, port: Number(at) };
        context.addIssue({ code: 'custom', message: `hôte:port attendu, reçu « ${value} »` });
        return z.NEVER;
      }),
  );

const EngineEnv = z.object({
  ENGINE_HOST: text('127.0.0.1'),
  ENGINE_PORT: port(8650),
  DESK_DB_PATH: text(fileURLToPath(new URL('data/desk-demo.db', PROJECT_ROOT))),
  DESK_MAX_ORDER_VALUE: z.preprocess(unsetWhenEmpty, z.coerce.number().positive().optional()),
  DESK_LIVE_DB_PATH: text(fileURLToPath(new URL('data/desk-live.db', PROJECT_ROOT))),
  // The Simulation's journal is kept beside it, `-alpaca` added to its name; the file itself, the journal of the
  // Simulation on simulated prices, is no longer opened.
  DESK_SIM_DB_PATH: text(fileURLToPath(new URL('data/desk-sim.db', PROJECT_ROOT))),
  // The lists, common to both accounts.
  DESK_LISTS_PATH: text(fileURLToPath(new URL('data/desk-lists.db', PROJECT_ROOT))),
  // The lab's bars and runs, apart from every account.
  DESK_LAB_DB_PATH: text(fileURLToPath(new URL('data/desk-lab.db', PROJECT_ROOT))),
  DESK_AUTH_PATH: text(fileURLToPath(new URL('data/desk-auth.json', PROJECT_ROOT))),
  DESK_WEB_ROOT: text(fileURLToPath(new URL('dist/web', PROJECT_ROOT))),
  DESK_ALLOWED_HOSTS: z.preprocess(unsetWhenEmpty, z.string().default('')),
  IBKR_HOST: text('127.0.0.1'),
  IBKR_PORT: port(4002),
  // Not 0: IBKR gives clientId 0 to the orders of TWS and the mobile, which the desk would then take for its own.
  IBKR_CLIENT_ID: z.preprocess(unsetWhenEmpty, z.coerce.number().int().min(1).default(1)),
  IBKR_LIVE_PORT: port(4001),
  // The live gateway on a host of its own, and its window with it: Docker Compose runs each gateway in its container.
  IBKR_LIVE_HOST: z.preprocess(unsetWhenEmpty, z.string().trim().min(1).optional()),
  // IBC's command servers of the paper and live gateways, for the logout (compose of the ib-gateway stack).
  IBKR_COMMAND_PORT: port(7462),
  IBKR_VNC_PORT: port(5900),
  IBKR_VNC_PASSWORD_FILE: z.preprocess(unsetWhenEmpty, z.string().optional()),
  // The live gateway's container (gateway/docker-compose.yml), restarted by the engine when it hangs on its way out.
  IBKR_LIVE_CONTAINER: text('ib-gateway-live'),
  HERMES_WEBHOOK_URL: z.preprocess(unsetWhenEmpty, z.url().optional()),
  HERMES_WEBHOOK_SECRET: z.preprocess(unsetWhenEmpty, z.string().min(16).optional()),
  // Alpaca's keys: the Simulation's market data, the lab's history and the news tab; without them all three are off.
  ALPACA_API_KEY_ID: z.preprocess(unsetWhenEmpty, z.string().optional()),
  ALPACA_API_SECRET_KEY: z.preprocess(unsetWhenEmpty, z.string().optional()),
  // Alpaca's market data from another address, REST and stream alike: the stand-in of the tests and the showcase.
  ALPACA_MARKET_URL: z.preprocess(unsetWhenEmpty, z.url().optional()),
  // Eulerpool's key, for the chart's fundamentals; without it the three indicators draw nothing.
  EULERPOOL_API_KEY: z.preprocess(unsetWhenEmpty, z.string().optional()),
  HOMEASSISTANT_WEBHOOK_URL: z.preprocess(unsetWhenEmpty, z.url().optional()),
  // The spoken conversation with Hermes (Cmd+E): the house's speech servers (Wyoming, host:port) and Hermes' desk
  // profile (Sonnet), with the key of its OpenAI-format API (HERMES_API_KEY of hermes/.env); without the key the voice is off.
  VOICE_STT: address('127.0.0.1:10300'),
  VOICE_TTS: address('127.0.0.1:10200'),
  VOICE_HERMES_URL: z.preprocess(unsetWhenEmpty, z.url().default('http://127.0.0.1:8642/p/desk/v1')),
  // The voice the speech server reads with (Pocket TTS: charles; Piper: its model's name).
  VOICE_NAME: text('charles'),
  HERMES_API_KEY: z.preprocess(unsetWhenEmpty, z.string().optional()),
  // The Docker Engine API, through a proxy that allows reading containers and restarting them (docker-compose.yml), in
  // place of the docker command line.
  DESK_DOCKER_URL: z.preprocess(unsetWhenEmpty, z.url().optional()),
  // The desk run whole by Docker Compose: the folder of the secrets it shares with the gateways and Hermes' setup, the
  // containers it restarts to apply them, and Hermes' webhooks as it reaches them.
  DESK_SECRETS_DIR: z.preprocess(unsetWhenEmpty, z.string().optional()),
  IBKR_PAPER_CONTAINER: text('ib-gateway'),
  HERMES_CONTAINER: text('flight-desk-hermes'),
  HERMES_SETUP_CONTAINER: text('flight-desk-hermes-setup'),
  HERMES_WEBHOOKS: z.preprocess(unsetWhenEmpty, z.url().default('http://hermes:8644')),
});

export function readEngineConfig(env: Record<string, string | undefined>) {
  const parsed = EngineEnv.safeParse(env);
  if (!parsed.success) throw new Error(`Configuration invalide : ${z.prettifyError(parsed.error)}`);
  const e = parsed.data;
  return {
    host: e.ENGINE_HOST,
    port: e.ENGINE_PORT,
    dbPath: e.DESK_DB_PATH,
    authPath: e.DESK_AUTH_PATH,
    liveDbPath: e.DESK_LIVE_DB_PATH,
    simDbPath: join(dirname(e.DESK_SIM_DB_PATH), `${basename(e.DESK_SIM_DB_PATH, '.db')}-alpaca.db`),
    // DESK_BROKER, left in an older .env: no longer read (the Simulation is Alpaca's, IBKR always tried), told once.
    leftoverBroker: env.DESK_BROKER !== undefined && env.DESK_BROKER !== '',
    listsPath: e.DESK_LISTS_PATH,
    labPath: e.DESK_LAB_DB_PATH,
    maxOrderValue: e.DESK_MAX_ORDER_VALUE ?? null,
    webRoot: e.DESK_WEB_ROOT,
    extraAllowedHosts: e.DESK_ALLOWED_HOSTS.split(',').map((host) => host.trim()).filter(Boolean),
    ibkr: { host: e.IBKR_HOST, port: e.IBKR_PORT, liveHost: e.IBKR_LIVE_HOST ?? e.IBKR_HOST, livePort: e.IBKR_LIVE_PORT, clientId: e.IBKR_CLIENT_ID },
    ibcCommands: { host: e.IBKR_HOST, paper: e.IBKR_COMMAND_PORT },
    // The live gateway's window; its password made by the desk when Docker Compose runs it all.
    gatewayScreen: { host: e.IBKR_LIVE_HOST ?? e.IBKR_HOST, port: e.IBKR_VNC_PORT, passwordFile: e.IBKR_VNC_PASSWORD_FILE ?? (e.DESK_SECRETS_DIR ? join(e.DESK_SECRETS_DIR, 'vnc_password') : null) },
    liveContainer: e.IBKR_LIVE_CONTAINER,
    // Read once, into the Réglages view, when the desk has no alert route yet; the view holds it from then on.
    alpaca: e.ALPACA_API_KEY_ID && e.ALPACA_API_SECRET_KEY ? { key: e.ALPACA_API_KEY_ID, secret: e.ALPACA_API_SECRET_KEY } : null,
    alpacaMarketUrl: e.ALPACA_MARKET_URL ?? null,
    eulerpoolKey: e.EULERPOOL_API_KEY ?? null,
    alertRouteToImport: e.HERMES_WEBHOOK_URL && e.HERMES_WEBHOOK_SECRET ? { url: e.HERMES_WEBHOOK_URL, secret: e.HERMES_WEBHOOK_SECRET } : null,
    // A webhook of a Home Assistant automation, told each analysis just in for the phone to read aloud.
    homeAssistantWebhook: e.HOMEASSISTANT_WEBHOOK_URL ?? null,
    // Charles: an English voice of Pocket TTS's catalogue, speaking French; the one Home Assistant's assistant uses.
    voice: { stt: e.VOICE_STT, tts: e.VOICE_TTS, hermes: e.HERMES_API_KEY ? { url: e.VOICE_HERMES_URL.replace(/\/$/, ''), key: e.HERMES_API_KEY } : null, voice: e.VOICE_NAME },
    voiceHermesUrl: e.VOICE_HERMES_URL.replace(/\/$/, ''),
    dockerUrl: e.DESK_DOCKER_URL ?? null,
    stack: e.DESK_SECRETS_DIR
      ? { dir: e.DESK_SECRETS_DIR, containers: { paperGateway: e.IBKR_PAPER_CONTAINER, hermes: e.HERMES_CONTAINER, hermesSetup: e.HERMES_SETUP_CONTAINER }, hermesWebhooks: e.HERMES_WEBHOOKS }
      : null,
  };
}

export function localHostnames(extra: readonly string[]): Set<string> {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .flatMap((info) => (info ? [info.family === 'IPv6' ? `[${info.address}]` : info.address] : []));
  return new Set(['localhost', ...addresses, ...extra]);
}
