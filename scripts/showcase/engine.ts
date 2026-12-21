import { join } from 'node:path';
import { localHostnames } from '../../engine/src/config.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { createDesk } from '../../engine/src/desk.ts';
import { createPushFeed } from '../../engine/src/http.ts';
import { buildServer } from '../../engine/src/server.ts';
import { createDeskAuth } from '../../engine/src/settings/desk-auth.ts';
import { FakeGateway } from '../../engine/src/testing/fake-gateway.ts';
import { createWatchlistStore, FIRST_LIST } from '../../engine/src/watchlist/watchlists-store.ts';

// The showcase's engine, in this process: the desk and its server on the tests' broker, over the journals seeded in
// `work` (desk.db, desk-lists.db, desk-lab.db, desk-auth.json). Never the trader's engine nor data/.
export async function showcaseEngine(work: string): Promise<{ port: number; close: () => Promise<void> }> {
  const broker = new FakeGateway();
  const lists = openDatabase(join(work, 'desk-lists.db'));
  createWatchlistStore(lists).seed(
    FIRST_LIST,
    broker.instruments().map((i) => ({ symbol: i.symbol, currency: i.currency, primaryExchange: i.exchange })),
  );
  const desk = createDesk(openDatabase(join(work, 'desk.db')), broker, Date.now, { lists, lab: openDatabase(join(work, 'desk-lab.db')) });
  desk.executions.record(await broker.executions());
  const pushes = createPushFeed();
  const app = buildServer({ ...desk, auth: createDeskAuth(join(work, 'desk-auth.json'), Date.now), pushes: pushes.feed, allowedHosts: localHostnames([]), logger: false });
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { port: (app.server.address() as { port: number }).port, close: () => app.close() };
}
