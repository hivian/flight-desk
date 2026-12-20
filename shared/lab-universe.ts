import type { WatchItem } from './schemas.ts';
import { DAY_MS } from './time.ts';

// The stocks the lab trades: forty liquid US names across sectors, as IBKR names them, the two index ETFs among them
// as benchmarks (SPY is the one RS reads against). Their bars are harvested once, from LAB_DEFAULTS.historyFrom. US
// only: the lab trades no other market.
// The sector bounds how many of its stocks are held at once (LAB_DEFAULTS.maxPerSector).
export type LabUniverseItem = WatchItem & { name: string; sector: string };

const nasdaq = (symbol: string, name: string, sector: string): LabUniverseItem => ({ symbol, name, currency: 'USD', primaryExchange: 'NASDAQ', sector });
const nyse = (symbol: string, name: string, sector: string): LabUniverseItem => ({ symbol, name, currency: 'USD', primaryExchange: 'NYSE', sector });

const LAB_BENCHMARK = 'SPY';

export const LAB_UNIVERSE: readonly LabUniverseItem[] = [
  nasdaq('AAPL', 'Apple', 'Technologie'),
  nasdaq('MSFT', 'Microsoft', 'Technologie'),
  nasdaq('NVDA', 'Nvidia', 'Semi-conducteurs'),
  nasdaq('AMZN', 'Amazon.com', 'Consommation cyclique'),
  nasdaq('META', 'Meta Platforms', 'Communication'),
  nasdaq('GOOGL', 'Alphabet', 'Communication'),
  nasdaq('TSLA', 'Tesla', 'Consommation cyclique'),
  nasdaq('AMD', 'Advanced Micro Devices', 'Semi-conducteurs'),
  nasdaq('NFLX', 'Netflix', 'Communication'),
  nasdaq('COST', 'Costco', 'Consommation de base'),
  nasdaq('AVGO', 'Broadcom', 'Semi-conducteurs'),
  nasdaq('ADBE', 'Adobe', 'Technologie'),
  nasdaq('CSCO', 'Cisco', 'Technologie'),
  nasdaq('INTC', 'Intel', 'Semi-conducteurs'),
  nasdaq('QCOM', 'Qualcomm', 'Semi-conducteurs'),
  nasdaq('TXN', 'Texas Instruments', 'Semi-conducteurs'),
  nasdaq('MU', 'Micron', 'Semi-conducteurs'),
  nasdaq('PEP', 'PepsiCo', 'Consommation de base'),
  nasdaq('QQQ', 'Invesco QQQ (Nasdaq 100)', 'Indice'),
  nyse('JPM', 'JPMorgan Chase', 'Finance'),
  nyse('BAC', 'Bank of America', 'Finance'),
  nyse('GS', 'Goldman Sachs', 'Finance'),
  nyse('V', 'Visa', 'Finance'),
  nyse('MA', 'Mastercard', 'Finance'),
  nyse('XOM', 'Exxon Mobil', 'Énergie'),
  nyse('CVX', 'Chevron', 'Énergie'),
  nyse('LLY', 'Eli Lilly', 'Santé'),
  nyse('UNH', 'UnitedHealth', 'Santé'),
  nyse('MRK', 'Merck', 'Santé'),
  nyse('ABBV', 'AbbVie', 'Santé'),
  nyse('CRM', 'Salesforce', 'Technologie'),
  nyse('ORCL', 'Oracle', 'Technologie'),
  nyse('WMT', 'Walmart', 'Consommation de base'),
  nyse('HD', 'Home Depot', 'Consommation cyclique'),
  nyse('PG', 'Procter & Gamble', 'Consommation de base'),
  nyse('KO', 'Coca-Cola', 'Consommation de base'),
  nyse('DIS', 'Walt Disney', 'Communication'),
  nyse('CAT', 'Caterpillar', 'Industrie'),
  nyse('UBER', 'Uber', 'Consommation cyclique'),
  { symbol: LAB_BENCHMARK, name: 'SPDR S&P 500', currency: 'USD', primaryExchange: 'ARCA', sector: 'Indice' },
];

const labUniverseItem = (symbol: string) => LAB_UNIVERSE.find((item) => item.symbol === symbol);

// A blind run trades the same history under masks, so that what the model remembers of those years cannot help it: each
// stock under an alias (T01 to T38, the indices MARCHE and NASDAQ), its prices rescaled to start at 100, its dates moved
// 56 years on. 56 years are two 28-year cycles of the calendar: weekdays, leap years and summer times fall the same, so
// every day keeps its weekday and its sessions. The shape of a famous crash stays recognisable; its date and its names
// do not.
export const BLIND_SHIFT_DAYS = 20_454;
export const BLIND_SHIFT_MS = BLIND_SHIFT_DAYS * DAY_MS;
const BLIND_BENCHMARK = 'MARCHE';
const BLIND_INDICES: Record<string, string> = { [LAB_BENCHMARK]: BLIND_BENCHMARK, QQQ: 'NASDAQ' };
// The aliases are dealt once, the same for every blind run: a fixed shuffle (mulberry32), so a strategy written on one
// blind run reads the same stocks on another.
const BLIND_SEED = 20_201_202;
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
type BlindItem = LabUniverseItem & { source: string };
export const BLIND_UNIVERSE: readonly BlindItem[] = (() => {
  const stocks = shuffled(LAB_UNIVERSE.filter((item) => !BLIND_INDICES[item.symbol]), BLIND_SEED);
  const alias = (item: LabUniverseItem, symbol: string): BlindItem => ({ symbol, name: symbol, currency: item.currency, primaryExchange: 'LABO', sector: item.sector, source: item.symbol });
  return [
    ...stocks.map((item, i) => alias(item, `T${String(i + 1).padStart(2, '0')}`)),
    ...LAB_UNIVERSE.filter((item) => BLIND_INDICES[item.symbol]).map((item) => alias(item, BLIND_INDICES[item.symbol]!)),
  ];
})();

export const universeOf = (blind: boolean): readonly LabUniverseItem[] => (blind ? BLIND_UNIVERSE : LAB_UNIVERSE);
export const benchmarkOf = (blind: boolean): string => (blind ? BLIND_BENCHMARK : LAB_BENCHMARK);
// The real stock behind an alias, for the trader's eyes only; null for a real symbol.
export const blindSource = (symbol: string): string | null => BLIND_UNIVERSE.find((item) => item.symbol === symbol)?.source ?? null;
// A bar or clock time of a run as it really was, for the trader's eyes only: a blind run's are moved BLIND_SHIFT_DAYS on.
export const realTime = (run: { blind: boolean }, time: number): number => (run.blind ? time - BLIND_SHIFT_MS : time);
export const sectorOf = (symbol: string): string | null => (labUniverseItem(symbol) ?? BLIND_UNIVERSE.find((item) => item.symbol === symbol))?.sector ?? null;
