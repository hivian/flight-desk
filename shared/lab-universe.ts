import type { WatchItem } from './schemas.ts';
import { DAY_MS } from './time.ts';

// The stocks the lab trades: forty liquid US names across sectors, as IBKR names them, the two index ETFs among them
// as benchmarks (SPY is the one RS reads against). Their bars are harvested once, from LAB_DEFAULTS.historyFrom. US
// only: the lab trades no other market.
// The sector bounds how many of its stocks are held at once (LAB_DEFAULTS.maxPerSector). The ISIN names the company to
// Eulerpool for its reports and dividends (IBKR gives none for a US stock), each checked against OpenFIGI on 21 Dec.
// 2026. XOM's is Exxon Mobil's, under which Eulerpool keeps its history: ExxonMobil Holdings took the shares over one
// for one on 1 July 2026, and its own ISIN (US30233Q1085) is unknown there. Eulerpool knows no fund (SPY, QQQ: no
// dividends in the lab). An alias has none.
export type LabUniverseItem = WatchItem & { name: string; sector: string; isin?: string };

const nasdaq = (symbol: string, name: string, sector: string, isin: string): LabUniverseItem => ({ symbol, name, currency: 'USD', primaryExchange: 'NASDAQ', sector, isin });
const nyse = (symbol: string, name: string, sector: string, isin: string): LabUniverseItem => ({ symbol, name, currency: 'USD', primaryExchange: 'NYSE', sector, isin });

const LAB_BENCHMARK = 'SPY';

export const LAB_UNIVERSE: readonly LabUniverseItem[] = [
  nasdaq('AAPL', 'Apple', 'Technologie', 'US0378331005'),
  nasdaq('MSFT', 'Microsoft', 'Technologie', 'US5949181045'),
  nasdaq('NVDA', 'Nvidia', 'Semi-conducteurs', 'US67066G1040'),
  nasdaq('AMZN', 'Amazon.com', 'Consommation cyclique', 'US0231351067'),
  nasdaq('META', 'Meta Platforms', 'Communication', 'US30303M1027'),
  nasdaq('GOOGL', 'Alphabet', 'Communication', 'US02079K3059'),
  nasdaq('TSLA', 'Tesla', 'Consommation cyclique', 'US88160R1014'),
  nasdaq('AMD', 'Advanced Micro Devices', 'Semi-conducteurs', 'US0079031078'),
  nasdaq('NFLX', 'Netflix', 'Communication', 'US64110L1061'),
  nasdaq('COST', 'Costco', 'Consommation de base', 'US22160K1051'),
  nasdaq('AVGO', 'Broadcom', 'Semi-conducteurs', 'US11135F1012'),
  nasdaq('ADBE', 'Adobe', 'Technologie', 'US00724F1012'),
  nasdaq('CSCO', 'Cisco', 'Technologie', 'US17275R1023'),
  nasdaq('INTC', 'Intel', 'Semi-conducteurs', 'US4581401001'),
  nasdaq('QCOM', 'Qualcomm', 'Semi-conducteurs', 'US7475251036'),
  nasdaq('TXN', 'Texas Instruments', 'Semi-conducteurs', 'US8825081040'),
  nasdaq('MU', 'Micron', 'Semi-conducteurs', 'US5951121038'),
  nasdaq('PEP', 'PepsiCo', 'Consommation de base', 'US7134481081'),
  nasdaq('QQQ', 'Invesco QQQ (Nasdaq 100)', 'Indice', 'US46090E1038'),
  nyse('JPM', 'JPMorgan Chase', 'Finance', 'US46625H1005'),
  nyse('BAC', 'Bank of America', 'Finance', 'US0605051046'),
  nyse('GS', 'Goldman Sachs', 'Finance', 'US38141G1040'),
  nyse('V', 'Visa', 'Finance', 'US92826C8394'),
  nyse('MA', 'Mastercard', 'Finance', 'US57636Q1040'),
  nyse('XOM', 'Exxon Mobil', 'Énergie', 'US30231G1022'),
  nyse('CVX', 'Chevron', 'Énergie', 'US1667641005'),
  nyse('LLY', 'Eli Lilly', 'Santé', 'US5324571083'),
  nyse('UNH', 'UnitedHealth', 'Santé', 'US91324P1021'),
  nyse('MRK', 'Merck', 'Santé', 'US58933Y1055'),
  nyse('ABBV', 'AbbVie', 'Santé', 'US00287Y1091'),
  nyse('CRM', 'Salesforce', 'Technologie', 'US79466L3024'),
  nyse('ORCL', 'Oracle', 'Technologie', 'US68389X1054'),
  nyse('WMT', 'Walmart', 'Consommation de base', 'US9311421039'),
  nyse('HD', 'Home Depot', 'Consommation cyclique', 'US4370761029'),
  nyse('PG', 'Procter & Gamble', 'Consommation de base', 'US7427181091'),
  nyse('KO', 'Coca-Cola', 'Consommation de base', 'US1912161007'),
  nyse('DIS', 'Walt Disney', 'Communication', 'US2546871060'),
  nyse('CAT', 'Caterpillar', 'Industrie', 'US1491231015'),
  nyse('UBER', 'Uber', 'Consommation cyclique', 'US90353T1007'),
  { symbol: LAB_BENCHMARK, name: 'SPDR S&P 500', currency: 'USD', primaryExchange: 'ARCA', sector: 'Indice', isin: 'US78462F1030' },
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
