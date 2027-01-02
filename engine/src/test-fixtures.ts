import { setTimeout as sleep } from 'node:timers/promises';
import { ACCOUNT_HEADER } from '../../shared/api.ts';
import type { AccountChoice, BrokerAccount, WatchItem } from '../../shared/schemas.ts';
import { fakeSimulation } from './testing/fake-alpaca.ts';
import { IbkrDouble } from './testing/ibkr-double.ts';
import type { BracketOrder, BrokerGateway, PlacedOrder, SingleOrder } from './broker/gateway.ts';
import type { Db } from './db/database.ts';
import { createDesk } from './desk.ts';
import type { NewsFeed } from './news/news-feed.ts';
import { buildServer } from './server.ts';
import { createExecutionStore } from './trades/execution-store.ts';
import type { DeskAuth } from './settings/desk-auth.ts';

export const SIMULATED_NOW = Date.UTC(2026, 10, 2, 15, 0);

export { airbusOrder } from '../../shared/test-fixtures.ts';

// What a page showing `account` says with each gesture.
export const shownOn = (account: AccountChoice) => ({ [ACCOUNT_HEADER]: account });

// A broker that counts the brackets it is asked for, answers after a delay and can fail its first calls.
export class ScriptedBroker extends IbkrDouble {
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
    if (this.#failures-- > 0) throw new Error('connection lost');
    return super.placeBracket(order);
  }

  override async placeSingle(order: SingleOrder): Promise<PlacedOrder> {
    this.calls.push(order.ref);
    await sleep(this.#delayMs);
    if (this.#failures-- > 0) throw new Error('connection lost');
    return super.placeSingle(order);
  }
}

// The same one giving itself for the Simulation: a paper account too, told apart by `simulated`.
export class SimulationDouble extends ScriptedBroker {
  override account(): BrokerAccount {
    return { ...super.account(), simulated: true };
  }
}

// A broker of any kind that counts the orders it is asked for, answers after a delay, can fail its first calls, and can
// be told offline.
export type Scripted<B extends BrokerGateway> = B & { calls: string[]; offline: boolean };
export function scripted<B extends BrokerGateway>(broker: B, { failures = 0, delayMs = 0 } = {}): Scripted<B> {
  const told = Object.assign(broker, { calls: [] as string[], offline: false });
  const account = broker.account.bind(broker);
  const placeBracket = broker.placeBracket.bind(broker);
  const placeSingle = broker.placeSingle.bind(broker);
  let left = failures;
  const asked = async (ref: string) => {
    told.calls.push(ref);
    await sleep(delayMs);
    if (left-- > 0) throw new Error('connection lost');
  };
  return Object.assign(told, {
    account: (): BrokerAccount => ({ ...account(), connected: !told.offline }),
    placeBracket: async (order: BracketOrder) => (await asked(order.ref), placeBracket(order)),
    placeSingle: async (order: SingleOrder) => (await asked(order.ref), placeSingle(order)),
  });
}

// The US stocks the tests' Simulation follows from the start.
const US_LIST: WatchItem[] = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'META'].map((symbol) => ({ symbol, currency: 'USD', primaryExchange: 'NASDAQ' }));

// The Simulation as a desk opened with Alpaca's keys has it, for the browser tests: SimulatedBroker on the fake Alpaca,
// the US stocks followed, the fills of `db` its positions and cash. `alpaca.trade` prints a trade.
export async function simulationOn(db: Db, options: { failures?: number; delayMs?: number } = {}) {
  const { broker, alpaca } = await fakeSimulation({ follow: US_LIST, journal: createExecutionStore(db).all() });
  return { broker: scripted(broker, options), alpaca };
}

const LOCAL = '127.0.0.1';
// The engine on a free local port, serving the built interface: what the browser tests open. Its broker closes with it.
// extra: the rest of the server's options a test gives (fills, a company's events, fundamentals).
export async function serveDesk(
  db: Db,
  broker: BrokerGateway,
  webRoot: string,
  { news = null, auth, ...extra }: { news?: NewsFeed | null; auth?: DeskAuth } & Partial<Parameters<typeof buildServer>[0]> = {},
) {
  const app = buildServer({ ...createDesk(db, broker, Date.now), allowedHosts: new Set([LOCAL]), logger: false, webRoot, news, auth, ...extra });
  app.addHook('onClose', async () => broker.close?.());
  return { app, url: await app.listen({ host: LOCAL, port: 0 }) };
}

// The engine on the Simulation, for the browser tests: simulationOn's broker behind serveDesk.
export async function serveSimulation(db: Db, webRoot: string, extra: Parameters<typeof serveDesk>[3] = {}, script: { failures?: number; delayMs?: number } = {}) {
  const { broker, alpaca } = await simulationOn(db, script);
  return { ...(await serveDesk(db, broker, webRoot, extra)), broker, alpaca };
}
