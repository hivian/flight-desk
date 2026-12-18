import type { OrderRequest } from './schemas.ts';

// A v4-shaped id, as the page's crypto.randomUUID gives one: shared/ sees neither the browser's nor Node's globals.
const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

// A bracket order as the tests of the engine and of the page send it: a long on Airbus, each field overridable.
export const airbusOrder = (overrides: Partial<OrderRequest> = {}): OrderRequest => ({
  clientOrderId: uuid(),
  mode: 'paper',
  symbol: 'AIR',
  side: 'LONG',
  orderType: 'LMT',
  entry: 152,
  stop: 149,
  target: 160,
  qty: 40,
  decision: { thesis: 'Cassure du range hebdo', invalidation: 'Retour sous 149' },
  ...overrides,
});
