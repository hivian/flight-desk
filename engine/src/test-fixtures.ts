import { setTimeout as sleep } from 'node:timers/promises';
import type { BrokerAccount } from '../../shared/schemas.ts';
import { FakeGateway } from './testing/fake-gateway.ts';
import type { BracketOrder, BrokerGateway, PlacedOrder, SingleOrder } from './broker/gateway.ts';
import type { Db } from './db/database.ts';
import { createDesk } from './desk.ts';
import type { NewsFeed } from './news/news-feed.ts';
import { buildServer } from './server.ts';
import type { DeskAuth } from './settings/desk-auth.ts';

export const SIMULATED_NOW = Date.UTC(2026, 10, 2, 15, 0);

export { airbusOrder } from '../../shared/test-fixtures.ts';

// A broker that counts the brackets it is asked for, answers after a delay and can fail its first calls.
export class ScriptedBroker extends FakeGateway {
  calls: string[] = [];
  offline = false;
  #failures: number;
  #delayMs: number;

  constructor({ failures = 0, delayMs = 0, now = () => SIMULATED_NOW, fills = false } = {}) {
    super({ now, tickMs: 0, fills });
    this.#failures = failures;
    this.#delayMs = delayMs;
  }

  override account(): BrokerAccount {
    return { ...super.account(), connected: !this.offline };
  }

  override async placeBracket(order: BracketOrder): Promise<PlacedOrder> {
    this.calls.push(order.ref);
    await sleep(this.#delayMs);
    if (this.#failures-- > 0) throw new Error('connexion perdue');
    return super.placeBracket(order);
  }

  override async placeSingle(order: SingleOrder): Promise<PlacedOrder> {
    this.calls.push(order.ref);
    await sleep(this.#delayMs);
    if (this.#failures-- > 0) throw new Error('connexion perdue');
    return super.placeSingle(order);
  }
}

const LOCAL = '127.0.0.1';
// The engine on a free local port, serving the built interface: what the browser tests open.
// extra: the rest of the server's options a test gives (fills, a company's events, fundamentals).
export async function serveDesk(
  db: Db,
  broker: BrokerGateway,
  webRoot: string,
  { news = null, auth, ...extra }: { news?: NewsFeed | null; auth?: DeskAuth } & Partial<Parameters<typeof buildServer>[0]> = {},
) {
  const app = buildServer({ ...createDesk(db, broker, Date.now), allowedHosts: new Set([LOCAL]), logger: false, webRoot, news, auth, ...extra });
  return { app, url: await app.listen({ host: LOCAL, port: 0 }) };
}
