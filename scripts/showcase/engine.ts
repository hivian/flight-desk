import { join } from 'node:path';
import { localHostnames } from '../../engine/src/config.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { createDesk } from '../../engine/src/desk.ts';
import { createPushFeed } from '../../engine/src/http.ts';
import { buildServer } from '../../engine/src/server.ts';
import { createDeskAuth } from '../../engine/src/settings/desk-auth.ts';
import { fakeSimulation } from '../../engine/src/testing/fake-alpaca.ts';
import { createExecutionStore } from '../../engine/src/trades/execution-store.ts';
import { createWatchlistStore, FIRST_LIST } from '../../engine/src/watchlist/watchlists-store.ts';
import { SHOWCASE_LIST, SHOWCASE_STOPS } from './seed.ts';

// How often each stock followed prints a trade: the desk alive in the pictures and the film.
const TRADE_EVERY_MS = 1000;

// The showcase's engine, in this process: the desk and its server on the Simulation, as a newcomer opens it with
// Alpaca's keys, on the tests' fake Alpaca (generated prices, never real ones), over the journals seeded in `work`
// (desk.db, desk-lists.db, desk-lab.db, desk-auth.json). Never the trader's engine nor data/.
export async function showcaseEngine(work: string): Promise<{ port: number; close: () => Promise<void> }> {
  const lists = openDatabase(join(work, 'desk-lists.db'));
  createWatchlistStore(lists).seed(FIRST_LIST, SHOWCASE_LIST);
  const db = openDatabase(join(work, 'desk.db'));
  // Its positions from the seeded fills, as the engine rebuilds them; their stops placed as the trader placed them.
  const { broker } = await fakeSimulation({ follow: SHOWCASE_LIST, journal: createExecutionStore(db).all(), tradeEveryMs: TRADE_EVERY_MS });
  for (const [i, stop] of SHOWCASE_STOPS.entries()) await broker.placeSingle({ ref: `showcase-stop-${i}`, ...stop });
  const desk = createDesk(db, broker, Date.now, { lists, lab: openDatabase(join(work, 'desk-lab.db')) });
  const pushes = createPushFeed();
  const app = buildServer({ ...desk, auth: createDeskAuth(join(work, 'desk-auth.json'), Date.now), pushes: pushes.feed, allowedHosts: localHostnames([]), logger: false });
  app.addHook('onClose', async () => broker.close());
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { port: (app.server.address() as { port: number }).port, close: () => app.close() };
}
