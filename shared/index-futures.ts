import { continuousQuery } from './schemas.ts';

// root: how the desk names the future, as TradingView does (FDAX for FDAX1!): the trading class of its standard contract
// at IBKR, the most traded, not its mini nor its micro. ibkr: IBKR's symbol, when it is not the root.
type IndexFuture = { root: string; ibkr?: string; name: string; aliases: string[] };

// The stock indices the search knows by name: an index is charted through its continuous future (NQ1! for the
// Nasdaq 100). EUR and USD ones only, as the desk's stocks.
const INDEX_FUTURES: IndexFuture[] = [
  { root: 'NQ', name: 'Nasdaq 100', aliases: ['NDX', 'US Tech 100', 'US100'] },
  { root: 'ES', name: 'S&P 500', aliases: ['SPX', 'US500'] },
  { root: 'YM', name: 'Dow Jones', aliases: ['DJIA', 'US30'] },
  { root: 'RTY', name: 'Russell 2000', aliases: ['US2000'] },
  { root: 'FDAX', ibkr: 'DAX', name: 'DAX 40', aliases: ['Allemagne', 'GER40'] },
  { root: 'FESX', ibkr: 'ESTX50', name: 'Euro Stoxx 50', aliases: ['SX5E', 'EU50'] },
  { root: 'FCE', ibkr: 'CAC40', name: 'CAC 40', aliases: ['France', 'FRA40'] },
  { root: 'FIB', ibkr: 'FTMIB', name: 'FTSE MIB', aliases: ['Italie', 'ITA40'] },
  { root: 'MIX', ibkr: 'IBEX', name: 'IBEX 35', aliases: ['Espagne', 'ESP35'] },
  { root: 'NKD', name: 'Nikkei 225', aliases: ['Japon', 'JP225'] },
  { root: 'VX', ibkr: 'VIX', name: 'VIX', aliases: ['Volatilité', 'Volatility'] },
];

// Letters and digits only, unaccented, in capitals: « S&P 500 » and « sp500 » read alike.
const key = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();

// What a name answers to: the whole of it, or any of its words, starting with the query.
const answers = (name: string, wanted: string) => [name, ...name.split(/[\s-]+/)].some((part) => key(part).startsWith(wanted));

const isIndex = (index: IndexFuture, root: string) => root === index.root || root === index.ibkr;

// The roots of the futures a search means: an index by its name, one of its aliases or its root, and any other future
// typed as continuous (GC1 for gold), by its IBKR symbol.
export function futureRoots(query: string): string[] {
  const wanted = key(query);
  if (!wanted) return [];
  const asked = continuousQuery(query);
  const indices = INDEX_FUTURES.filter(
    (index) => (asked && isIndex(index, asked)) || index.root.startsWith(wanted) || [index.name, ...index.aliases].some((name) => answers(name, wanted)),
  ).map((index) => index.root);
  return asked && !INDEX_FUTURES.some((index) => isIndex(index, asked)) ? [...indices, asked] : indices;
}

// The future at IBKR: its symbol, and for an index the trading class of its standard contract (FDAX among the DAX's).
export function brokerFuture(root: string): { symbol: string; tradingClass?: string } {
  const index = INDEX_FUTURES.find((i) => i.root === root);
  return index ? { symbol: index.ibkr ?? root, tradingClass: root } : { symbol: root };
}

// How the desk names a continuous future: its index when known, else what IBKR calls the contract.
export const continuousName = (root: string, brokerName: string) => `${INDEX_FUTURES.find((index) => index.root === root)?.name ?? brokerName.trim()}, continu`;
