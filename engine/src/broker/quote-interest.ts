import type { BrokerGateway } from './gateway.ts';

// What a page shows: the chart's stock, the list open.
type PageShown = { chart?: string; list?: string };

// The stocks the desk keeps a live quote for: IBKR serves an account about 100 market data lines at once, fewer than
// the lists hold. The stocks held, those with an order or a price alert waiting, and what each open page shows; the
// others stay followed (contract, bars, orders) without a quote.
export function createQuoteInterest(
  gateway: Pick<BrokerGateway, 'account' | 'onAccount' | 'quoteOnly'>,
  { alerted, listed }: { alerted: () => readonly string[]; listed: (listId: string) => readonly string[] },
) {
  const pages = new Set<PageShown>();
  let charts: string[] = [];
  let others: string[] = [];
  let told: string | null = null;
  // In the order of interest, for a broker that can quote only so many (Alpaca's stream): the charts shown, the
  // positions, the working orders, then the alerts and the lists shown.
  const tell = () => {
    const { positions, orders } = gateway.account();
    const quoted = new Set([...charts, ...positions.map((p) => p.symbol), ...orders.map((o) => o.symbol), ...others]);
    const key = [...quoted].join();
    if (key === told) return;
    told = key;
    gateway.quoteOnly?.(quoted);
  };
  // The alerts and the lists read again: a page opened or closed, a list or an alert changed.
  const reread = () => {
    charts = [...pages].flatMap(({ chart }) => (chart ? [chart] : []));
    others = [...alerted(), ...[...pages].flatMap(({ list }) => (list ? listed(list) : []))];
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
