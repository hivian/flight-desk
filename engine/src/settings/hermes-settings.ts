import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { HermesSettingsChange, RouteChange } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';
import { deskSetting } from '../db/desk-setting.ts';
import { msg, t } from '../../../shared/i18n.ts';

const KEY = 'hermes';
const DEFAULT_MCP_PORT = 8652;

// The token itself is shown once, when generated; only its hash is kept. A route secret signs every request, so
// it is kept as is, never sent back to the browser.
const Route = z.object({ enabled: z.boolean(), url: z.string().nullable(), secret: z.string().nullable() });
const NO_ROUTE = { enabled: false, url: null, secret: null };
const Stored = z.object({
  mcp: z.object({ enabled: z.boolean(), host: z.string(), port: z.number(), tokenHash: z.string().nullable() }),
  // Added after the first settings were stored: absent means not set yet.
  alerts: Route.default(NO_ROUTE),
  analyses: Route.default(NO_ROUTE),
  // The lab's trader route: Hermes is posted each turn of a run there.
  trader: Route.default(NO_ROUTE),
  reviews: Route.extend({
    // Trades closed from then on are sent for review: turning reviews on does not send the whole history at once.
    since: z.number().nullable().default(null),
  }),
});
type Stored = z.infer<typeof Stored>;
export type McpEndpoint = Pick<Stored['mcp'], 'enabled' | 'host' | 'port'>;
export type RouteTarget = { url: string; secret: string };

const DEFAULTS: Stored = {
  mcp: { enabled: false, host: '127.0.0.1', port: DEFAULT_MCP_PORT, tokenHash: null },
  alerts: NO_ROUTE,
  analyses: NO_ROUTE,
  trader: NO_ROUTE,
  reviews: { ...NO_ROUTE, since: null },
};

const hashOf = (token: string) => createHash('sha256').update(token).digest();
const sameEndpoint = (a: McpEndpoint, b: McpEndpoint) => a.enabled === b.enabled && a.host === b.host && a.port === b.port;
const targetOf = ({ enabled, url, secret }: z.infer<typeof Route>): RouteTarget | null => (enabled && url && secret ? { url, secret } : null);

export const ROUTE_MISSING = msg('Pour prévenir Hermes, donne l’adresse de sa route et son secret.');

export function createHermesSettings(db: Db, now: () => number) {
  const setting = deskSetting(db, KEY, Stored);
  const read = (): Stored => setting.read() ?? DEFAULTS;
  const write = setting.write;
  const routeFrom = (change: RouteChange, stored: z.infer<typeof Route>) => ({
    enabled: change.enabled,
    url: change.url,
    secret: change.secret ?? stored.secret,
  });

  return {
    current: read,
    // `mcpChanged`: whether the listener must be reopened; an error when a route is turned on without its address.
    change: (change: HermesSettingsChange): { error: string } | { mcpChanged: boolean } => {
      const stored = read();
      const alerts = routeFrom(change.alerts, stored.alerts);
      const reviews = routeFrom(change.reviews, stored.reviews);
      const analyses = change.analyses ? routeFrom(change.analyses, stored.analyses) : stored.analyses;
      const trader = change.trader ? routeFrom(change.trader, stored.trader) : stored.trader;
      if ([alerts, reviews, analyses, trader].some((r) => r.enabled && (r.url === null || r.secret === null))) return { error: t(ROUTE_MISSING) };
      const endpoint = { enabled: change.mcpEnabled, host: change.mcpHost, port: change.mcpPort };
      const since = reviews.enabled ? (stored.reviews.enabled ? stored.reviews.since : now()) : null;
      write({ mcp: { ...stored.mcp, ...endpoint }, alerts, analyses, trader, reviews: { ...reviews, since } });
      return { mcpChanged: !sameEndpoint(stored.mcp, endpoint) };
    },
    // The route the .env used to hold, taken once while the desk has none of its own.
    importAlertRoute: (route: RouteTarget): boolean => {
      const stored = read();
      if (stored.alerts.url !== null) return false;
      write({ ...stored, alerts: { enabled: true, ...route } });
      return true;
    },
    setToken: (token: string | null) => {
      const settings = read();
      write({ ...settings, mcp: { ...settings.mcp, tokenHash: token === null ? null : hashOf(token).toString('hex') } });
    },
    tokenSet: () => read().mcp.tokenHash !== null,
    tokenMatches: (token: string): boolean => {
      const stored = read().mcp.tokenHash;
      return stored !== null && timingSafeEqual(hashOf(token), Buffer.from(stored, 'hex'));
    },
    // Where each route sends, or null while it is off.
    alertTarget: () => targetOf(read().alerts),
    analysisTarget: () => targetOf(read().analyses),
    traderTarget: () => targetOf(read().trader),
    reviewTarget: (): (RouteTarget & { since: number }) | null => {
      const stored = read();
      const target = targetOf(stored.reviews);
      if (!target) return null;
      // Turned on before the desk kept when (an older journal): it counts from the first time it is read, never from the
      // account's whole history, which would wake Hermes for every trade ever closed.
      const since = stored.reviews.since ?? now();
      if (stored.reviews.since === null) write({ ...stored, reviews: { ...stored.reviews, since } });
      return { ...target, since };
    },
  };
}
