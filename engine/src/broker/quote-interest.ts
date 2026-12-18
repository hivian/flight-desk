import type { BrokerGateway } from './gateway.ts';

// What a page shows: the chart's stock, the list open.
export type PageShown = { chart?: string; list?: string };

// The stocks the desk keeps a live quote for: IBKR serves an account about 100 market data lines at once, fewer than
// the lists hold. The stocks held, those with an order or a price alert waiting, and what each open page shows; the
// others stay followed (contract, bars, orders) without a quote.
export function createQuoteInterest(
  gateway: Pick<BrokerGateway, 'account' | 'onAccount' | 'quoteOnly'>,
  { alerted, listed }: { alerted: () => readonly string[]; listed: (listId: string) => readonly string[] },
) {
  const pages = new Set<PageShown>();
  let shown = new Set<string>();
  let told: string | null = null;
  const tell = () => {
    const { positions, orders } = gateway.account();
    const quoted = new Set([...shown, ...positions.map((p) => p.symbol), ...orders.map((o) => o.symbol)]);
    const key = [...quoted].sort().join();
    if (key === told) return;
    told = key;
    gateway.quoteOnly?.(quoted);
  };
  // The alerts and the lists read again: a page opened or closed, a list or an alert changed.
  const reread = () => {
    shown = new Set(alerted());
    for (const { chart, list } of pages) {
      if (chart) shown.add(chart);
      for (const symbol of list ? listed(list) : []) shown.add(symbol);
    }
    tell();
  };
  const stop = gateway.onAccount(tell);
  reread();
  return {
    // A page's stream: what it shows stays quoted until it closes.
    open(page: PageShown): () => void {
      pages.add(page);
      reread();
      return () => {
        pages.delete(page);
        reread();
      };
    },
    changed: reread,
    close: stop,
  };
}
