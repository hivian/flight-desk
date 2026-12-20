import { randomUUID } from 'node:crypto';
import { formatQuote } from '../../shared/format.ts';
import { OrderRequest } from '../../shared/schemas.ts';
import { addDays, DAY_MS, HOUR_MS, deskDay, deskMonday, deskTime } from '../../shared/time.ts';
import { history as demoHistory, UNIVERSE } from '../../engine/src/broker/demo-bars.ts';
import { createAnalysisStore } from '../../engine/src/analysis/analysis-store.ts';
import { outcomeOf } from '../../shared/analysis-record.ts';
import { createLabStore } from '../../engine/src/lab/lab-store.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../shared/risk.ts';
import type { LabOrder } from '../../shared/lab.ts';
import type { Bar } from '../../shared/schemas.ts';
import { createCoachingStore } from '../../engine/src/coaching/coaching-store.ts';
import { openDatabase } from '../../engine/src/db/database.ts';
import { canonicalOrder, createDecisionStore } from '../../engine/src/trading/decision-store.ts';
import { createExecutionStore } from '../../engine/src/trades/execution-store.ts';
import { createTradeTagStore } from '../../engine/src/trades/trade-tags.ts';

const DAY = DAY_MS;
const HOUR = HOUR_MS;
// Each trade sized on this risk to its stop, in euros, as the ticket sizes from the risk chosen.
const RISK_EUR = 120;
const COMMISSION = 2;
const USD_TO_EUR = 0.92;
// The currency the simulated broker trades each stock in.
const currencyOf = (symbol: string) => UNIVERSE.find((f) => f.symbol === symbol)?.currency ?? 'EUR';

// The demo's closed trades, all in the week before the one the demo is shot in, so that its review has a full week
// with Hermes' note; the positions and their orders come from the simulated broker itself.
const TRADES = [
  { symbol: 'MC', entry: 640, stop: 628, target: 664, exit: 662, day: 0, setup: 'support', verdict: 'plan_followed', reasons: "Entrée sur le retour au support de 640 comme prévu, sortie à l'objectif. L'invalidation (clôture sous 628) n'a jamais été approchée." },
  { symbol: 'SAN', entry: 94.1, stop: 92.6, target: 97.1, exit: 93.2, day: 0, setup: 'pullback', mistakes: ['early-exit'], verdict: 'early_exit', reasons: "Sortie à 93,20 alors que l'invalidation (clôture sous 92,60) n'était pas atteinte. La thèse tenait encore : la sortie suit la peur, pas le plan." },
  { symbol: 'BNP', entry: 62, stop: 60.8, target: 64.4, exit: 60.75, day: 1, setup: 'breakout', verdict: 'wrong_thesis', reasons: 'La cassure attendue n’a pas eu lieu, le stop a joué au niveau prévu. Perte de 1 R conforme au plan.' },
  { symbol: 'NVDA', entry: 117.09, stop: 114, target: 121, exit: 114.2, day: 1, setup: 'reversal', mistakes: ['fomo'], verdict: null, reasons: null },
  { symbol: 'TSLA', entry: 250, stop: 242, target: 266, exit: 266, day: 2, setup: 'breakout', verdict: null, reasons: null },
  { symbol: 'META', entry: 590, stop: 578, target: 614, exit: 579, day: 3, setup: 'reversal', mistakes: ['early-entry'], verdict: null, reasons: null },
  // Its invalidation above its stop: a close under 207 said the idea was wrong before the stop was reached.
  { symbol: 'AMZN', entry: 210, stop: 205, invalidation: 207, target: 220, exit: 218, day: 4, setup: 'support', mistakes: ['off-plan'], verdict: 'lucky_win', reasons: "L'invalidation (clôture sous 207) a été franchie mardi sans sortie ; le titre est ensuite reparti. Gain obtenu malgré le plan." },
] as const;

// The weeks before, a few trades each with no verdict: enough history for the calendar and the curve.
const HISTORY_WEEKS = 4;
const HISTORY_DAYS = [0, 2, 3];
const HISTORY_STOCKS: Record<string, number> = { TTE: 58.4, AIR: 148.2, ASML: 612, MSFT: 405, AAPL: 176.5, BNP: 60.4, MC: 618, TSLA: 231, SAN: 90.2, NVDA: 108.6, META: 566, AMZN: 196.4 };
// Results in R, in turn: wins larger than losses, as a desk that keeps its stops would show.
const HISTORY_R = [1.5, -1, 0.6, -1, 2.1, -0.5, 1.2, -1, 0.8, 2.4, -1, 0.3];
const HISTORY_P = [0.55, 0.6, 0.65, 0.7];
// Their setups in turn (ids of shared/journal-tags.ts' default list), and the mistakes tagged on a few losers.
const HISTORY_SETUPS = ['pullback', 'breakout', 'support', 'reversal'];
const HISTORY_MISTAKES: Record<number, string[]> = { 1: ['early-entry'], 3: ['oversize'], 7: ['fomo'] };
const STOP_SHARE = 0.015;
const TARGET_SHARE = 0.03;
const round = (value: number) => Math.round(value * 100) / 100;

function history(monday: number) {
  const symbols = Object.keys(HISTORY_STOCKS);
  return Array.from({ length: HISTORY_WEEKS * HISTORY_DAYS.length }, (_, i) => {
    const symbol = symbols[i % symbols.length]!;
    const entry = HISTORY_STOCKS[symbol]!;
    const stop = round(entry * (1 - STOP_SHARE));
    const r = HISTORY_R[i % HISTORY_R.length]!;
    const week = HISTORY_WEEKS - Math.floor(i / HISTORY_DAYS.length);
    return {
      symbol,
      p: HISTORY_P[i % HISTORY_P.length]!,
      entry,
      stop,
      target: round(entry * (1 + TARGET_SHARE)),
      exit: round(entry + r * (entry - stop)),
      at: monday - week * 7 * DAY + HISTORY_DAYS[i % HISTORY_DAYS.length]! * DAY,
      setup: HISTORY_SETUPS[i % HISTORY_SETUPS.length]!,
      mistakes: HISTORY_MISTAKES[i] ?? [],
      verdict: null,
      reasons: null,
    };
  });
}

// How many months back the calendar goes to show the reviewed week's month, in the desk's zone as the calendar counts.
export function monthsBackToSeededWeek(now = Date.now()): number {
  const months = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  return months(deskDay(now)) - months(addDays(deskDay(lastMonday(now)), 3));
}

const WEEKLY_NOTE =
  "Semaine de 7 trades, 3 suivis du plan.\n\nTon point faible reste la sortie : SAN quitté avant l'invalidation, AMZN gardé après elle. Les deux erreurs vont dans des sens opposés, ce qui montre que la règle n'est pas encore un réflexe.\n\nPour la semaine prochaine : note l'invalidation en prix dans le ticket et ne sors qu'à elle ou à l'objectif.";

// Hermes' other notes of that week, one per section of the journal: the daily signal, a stock's dossier, the
// observation month's review, a conversation at the desk. Hours from the week's Monday.
const NOTES = [
  { kind: 'review', hours: 9, symbol: null, body: "Bilan de la période d'observation, du 3 novembre au 3 décembre\n\n42 ordres envoyés, 9 au-delà d'une limite : 6 fois le nombre de trades du jour, 3 fois le risque par trade. Les dépassements viennent tous des après-midi qui suivent une perte.\n\nLimites que je fixerais : risque par trade 0,75 %, perte du jour 2 %, 4 trades par jour." },
  { kind: 'signal', hours: 3 * 24 + 8, symbol: 'NVDA', body: "Signal du jour : NVDA — un volume à 2,6 fois sa moyenne de 20 séances, sans nouvelle, sur un plus haut de trois mois.\n\nHypothèse (confiance moyenne) : des achats d'institutions avant les résultats. À surveiller : une clôture sous 114 l'invaliderait d'ici deux semaines." },
  { kind: 'note', hours: 6 * 24 + 18, symbol: 'MC', body: "MC — aucune position ; le trade de la semaine, acheté lundi sur le support de 640 et vendu à l'objectif. Le titre tient au-dessus de sa moyenne de 50 séances ; la prochaine résistance est vers 680." },
  { kind: 'note', hours: 6 * 24 + 18, symbol: 'AMZN', body: "AMZN — aucune position ; gagnant malgré une invalidation franchie mardi. Le titre a repris 218, mais le gain vient du marché, pas du plan." },
  { kind: 'conversation', hours: 5 * 24 + 11, symbol: 'MC', body: 'MC, 1D : biais haussier tant que 628 tient. On attend une clôture au-dessus de 664 pour parler de reprise de tendance.' },
] as const;

// Monday at midnight, in the desk's zone, of the week before the one of `now`: the week the engine's review names.
const lastMonday = (now: number): number => deskTime(addDays(deskMonday(now), -7));

export function seedDemo(dbPath: string, now = Date.now()): void {
  const db = openDatabase(dbPath);
  const store = createDecisionStore(db);
  const executions = createExecutionStore(db);
  const coaching = createCoachingStore(db);
  const tags = createTradeTagStore(db);
  const monday = lastMonday(now);
  const trades = [...history(monday), ...TRADES.map((t) => ({ ...t, at: monday + t.day * DAY }))];
  for (const t of trades) {
    const id = randomUUID();
    const opened = t.at + 10 * HOUR;
    const closed = opened + 5 * HOUR;
    const currency = currencyOf(t.symbol);
    const fx = currency === 'USD' ? USD_TO_EUR : 1;
    const qty = Math.max(1, Math.round(RISK_EUR / ((t.entry - t.stop) * fx)));
    const price = formatQuote;
    const invalidation = 'invalidation' in t ? t.invalidation : t.stop;
    // Read as the engine reads a request: a seed the engine would refuse fails here.
    const request = OrderRequest.parse({
      clientOrderId: id,
      mode: 'paper',
      symbol: t.symbol,
      side: 'LONG',
      orderType: 'LMT',
      entry: t.entry,
      stop: t.stop,
      target: t.target,
      qty,
      decision: { thesis: `Rebond sur ${price(t.entry)}, volume en hausse`, invalidation: `Clôture sous ${price(invalidation)}` },
      acknowledgedBreaches: [],
    });
    // Kept as the engine keeps a sent order.
    store.insert({ clientOrderId: id, request: canonicalOrder(request), checks: [], mode: 'paper', submittedAt: opened });
    const fill = (side: 'BUY' | 'SELL', at: number, price: number) =>
      ({ execId: `${t.symbol}-${side}-${at}`, permId: at % 1e6, orderRef: id, symbol: t.symbol, currency, side, qty, price, executedAt: at, fxToBase: fx, commission: COMMISSION }) as const;
    const buy = fill('BUY', opened, t.entry);
    executions.record([buy, fill('SELL', closed, t.exit)]);
    // Tagged as the trader tags a closed trade in Trades.
    tags.set(buy.execId, { setup: t.setup, mistakes: 'mistakes' in t ? [...t.mistakes] : [] }, closed + HOUR);
    // A trade is named by its first fill.
    if (t.verdict) coaching.recordReview(buy.execId, t.verdict, t.reasons!, closed + HOUR);
  }
  // Hermes' weekly note, written on the Sunday evening of that week.
  coaching.recordNote('weekly', WEEKLY_NOTE, monday + 6 * DAY + 20 * HOUR);
  for (const note of NOTES) coaching.recordNote(note.kind, note.body, monday + note.hours * HOUR, note.symbol);
  db.close();
}

// The lab's demo: six US stocks of the simulated broker's history, and a run where Hermes traded ten brackets over
// the last months, its strategy revised once, its notes and its last turns. Nothing of it reaches the account's DB.
const LAB_SYMBOLS = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'META'];
const EN = process.env.SHOWCASE_LANG === 'en';
export const LAB_RUN_NAME = EN ? 'Research 2022' : 'Recherche 2022';
const LAB_HOLDOUT_NAME = EN ? 'Holdout 2023' : 'Validation 2023';
// The lab's history stops mid-2023: the research run plays up to the holdout's eve, its holdout the half-year after.
const LAB_HISTORY_END = deskTime('2023-06-30');
const LAB_HOLDOUT_FROM = deskTime('2023-01-01');
const LAB_CAPITAL = 10_000;
const LAB_COMMISSION = 1;
// Every twelfth bar an entry, held six bars at most, the stop 2.5 % under, the target 5 % over.
const LAB_EVERY = 12;
const LAB_HOLD = 6;
const LAB_STOP = 0.025;
const LAB_TARGET = 0.05;
const LAB_TRADES = 10;
// The first trades were placed before the orders kept their stop and before their changes were logged.
const LAB_OLD_TRADES = 3;
const LAB_HOLDOUT_TRADES = 8;
const LAB_SETUPS = ['pullback MM20', 'cassure de range', 'retest de support'];
const LAB_STRATEGY_V1 = `## Setups
- **pullback MM20** : tendance haussière sur 60 séances, repli de trois à cinq barres sur la moyenne à 20, entrée sur la première barre qui reprend le plus haut de la veille.
- **cassure de range** : vingt séances sans nouveau plus haut, cassure en clôture sur volume supérieur à 1,5 fois la moyenne.
- **retest de support** : retour sur un creux tenu deux fois, barre de rejet, entrée au-dessus de son plus haut.

## Risque
1 % du NAV par trade, stop sous la barre d'entrée, objectif à deux fois le risque. Deux positions au plus, jamais la même valeur deux fois.`;
const LAB_STRATEGY_V2 = `${LAB_STRATEGY_V1}

## Révision 2
Le retest de support est retiré : ses stops sont touchés dans la séance même, avant que le rejet ne se confirme. Les pullbacks gardent leurs règles, avec une gestion écrite : à +1 R, stop à l'entrée et moitié de la sortie à l'objectif.`;
// Version 2's setups as rules a trader could follow by hand (lab_write_strategy's `rules`).
const LAB_RULES_V2 = [
  {
    setup: 'pullback MM20', timeframe: '1D', universe: 'Les 40 valeurs du labo, volume moyen 20 séances au-dessus du plancher de liquidité, hors trois séances avant une publication.',
    entry: 'Clôture au-dessus de la MM60 depuis 60 séances, repli de 3 à 5 barres jusqu’à la MM20 : limite au plus haut de la veille.', stop: 'Sous le plus bas de la barre d’entrée, 2,5 % au plus.',
    exit: 'Objectif à 2 R ; à +1 R, stop à l’entrée et moitié de la sortie à l’objectif ; le reste suivi sous le dernier creux, clôturé à six barres sans objectif.', size: '1 % de la NAV au stop, deux positions au plus.', invalidation: 'Clôture sous la MM20 avant l’entrée, ou publication dans les trois séances.',
  },
  {
    setup: 'cassure de range', timeframe: '1D', universe: 'Mêmes valeurs ; vingt séances sans nouveau plus haut.',
    entry: 'Clôture au-dessus du plus haut des 20 séances, volume au-dessus de 1,5 fois sa moyenne : au marché à l’ouverture suivante.', stop: 'Sous le milieu du range, 2,5 % au plus.',
    exit: 'Objectif à 2 R, clôturé à six barres sans objectif.', size: '1 % de la NAV au stop.', invalidation: 'Retour dans le range en clôture.',
  },
];

type SeedFill = Parameters<ReturnType<typeof createLabStore>['fills']['insert']>[1];
type SeedChange = Parameters<ReturnType<typeof createLabStore>['changes']['record']>[1];
type SeedClose = { at: number; summary: string; note: string };
type SeedTrades = { orders: LabOrder[]; fills: SeedFill[]; changes: SeedChange[]; closes: SeedClose[] };

// A run's trades as the lab's ledger makes them (engine/src/lab/ledger.ts): a limit at its price or better at the open,
// a stop at its price slipped a tick or at the open past it, a close at the market at the next open slipped a tick.
// Each sized on the NAV when it is placed (no trade overlaps another), its risk measured as the guard measures it.
function labTrades(bars: Map<string, Bar[]>, picks: { symbol: string; k: number; version: number; setup: string; kept: boolean; logged: boolean }[]): SeedTrades {
  const out: SeedTrades = { orders: [], fills: [], changes: [], closes: [] };
  const cash = (time: number) => LAB_CAPITAL + out.fills.filter((f) => f.executedAt <= time).reduce((sum, f) => sum + (f.side === 'SELL' ? 1 : -1) * f.qty * f.price - (f.commission ?? 0), 0);
  const limit = DEFAULT_LIMIT_CONFIG.limits.TRADE_RISK_PCT;
  for (const { symbol, k, version, setup, kept, logged } of picks) {
    const series = bars.get(symbol)!;
    const tick = UNIVERSE.find((f) => f.symbol === symbol)!.minTick;
    const placedAt = series[k - 1]!.time + 18 * HOUR;
    const nav = cash(placedAt);
    const entry = round(series[k]!.open);
    const stop = round(entry * (1 - LAB_STOP));
    const target = round(entry * (1 + LAB_TARGET));
    const qty = Math.max(1, Math.floor((nav * limit) / 100 / (entry - stop)));
    const measured = ((qty * (entry - stop)) / nav) * 100;
    const bracket = randomUUID();
    const leg = (role: LabOrder['role'], orderType: LabOrder['orderType'], price: number | null, at: number, decision: LabOrder['decision'] = null, id = `${bracket}-${role}`, inBracket = bracket): LabOrder => ({
      id, symbol, currency: 'USD', side: 'LONG', role, orderType, price, qty, bracket: inBracket, status: 'cancelled', placedAt: at, filledAt: null, decision,
    });
    const entryLeg = leg('entry', 'LMT', entry, placedAt, {
      thesis: `${setup} : ${symbol} reprend le plus haut de la veille après un repli de trois barres, volume en hausse.`,
      invalidation: `Clôture sous ${formatQuote(stop)}.`,
      setup, strategyVersion: version, riskPct: limit,
      checks: [{ kind: 'TRADE_RISK_PCT', measured, limit, state: measured >= limit * DEFAULT_LIMIT_CONFIG.nearRatio ? 'near' : 'ok' }],
      ...(kept ? { stop, target } : {}),
    });
    const stopLeg = leg('stop', 'STP', stop, placedAt);
    const targetLeg = leg('target', 'LMT', target, placedAt);
    const fill = (order: LabOrder, side: 'BUY' | 'SELL', price: number, executedAt: number): SeedFill => {
      order.status = 'filled';
      order.filledAt = executedAt;
      return { execId: `${order.id}.${executedAt}`, symbol, currency: 'USD', side, qty: order.qty, price, executedAt, fxToBase: 1, commission: LAB_COMMISSION, orderId: order.id, bracket: order.bracket, role: order.role };
    };
    entryLeg.status = 'filled';
    out.orders.push(entryLeg, stopLeg, targetLeg);
    out.fills.push(fill(entryLeg, 'BUY', entry, series[k]!.time));
    let done = false;
    // As the ledger fills them: on the entry's bar the stop at its price and the target not before the next.
    for (let j = k; j <= k + LAB_HOLD && !done; j++) {
      const bar = series[j]!;
      if (bar.low <= stop) out.fills.push(fill(stopLeg, 'SELL', round(j === k ? stop - tick : Math.min(bar.open, stop - tick)), bar.time));
      else if (j > k && bar.high >= target) out.fills.push(fill(targetLeg, 'SELL', round(Math.max(bar.open, target)), bar.time));
      else continue;
      done = true;
    }
    if (done) continue;
    // Neither reached in six bars: Hermes closes at the market, the exits cancelled with it.
    const decidedAt = series[k + LAB_HOLD]!.time + 18 * HOUR;
    const close = leg('target', 'MKT', null, decidedAt, null, `close-${bracket}-target`, `close-${bracket}`);
    out.orders.push(close);
    if (logged) for (const order of [stopLeg, targetLeg]) out.changes.push({ orderId: order.id, at: decidedAt, change: 'cancel', before: null, after: null });
    out.fills.push(fill(close, 'SELL', round(series[k + LAB_HOLD + 1]!.open - tick), series[k + LAB_HOLD + 1]!.time));
    out.closes.push({ at: decidedAt, summary: `${symbol} : six séances sans objectif, je sors au marché comme le setup le prévoit.`, note: `Clôture de ${symbol} : le ${setup} n’a pas donné son mouvement en six barres. Sortie à l’ouverture, pas de déplacement du stop.` });
  }
  return out;
}

// The trade the research run managed by hand: at +1 R its stop to the entry and half its exit at the target; the
// target reached, the stop trailed to +1 R; the rest closed at the market three bars on. Searched on the bars for a
// path that gives it; none, and the run has no such trade.
function managedTrade(bars: Map<string, Bar[]>, from: number, last: number, nav: number): (SeedTrades & { end: number }) | null {
  for (let k = from; k < from + 6; k++) {
    for (const symbol of LAB_SYMBOLS) {
      const s = bars.get(symbol)!;
      const tick = UNIVERSE.find((f) => f.symbol === symbol)!.minTick;
      const entry = round(s[k]!.open);
      const stop0 = round(entry * (1 - LAB_STOP));
      const risk = entry - stop0;
      const target = round(entry + 2 * risk);
      const trail = round(entry + risk);
      // In shares, even, for half of it to leave at the target: under the risk allowed.
      const qty = 2 * Math.floor((nav * DEFAULT_LIMIT_CONFIG.limits.TRADE_RISK_PCT) / 100 / risk / 2);
      const firstOf = (start: number, test: (bar: Bar) => boolean) => {
        for (let j = start; j <= last; j++) if (test(s[j]!)) return j;
        return null;
      };
      const j1 = firstOf(k, (bar) => bar.low <= stop0 || bar.high >= target || bar.close >= trail);
      if (j1 === null || j1 > k + 8 || s[j1]!.low <= stop0 || s[j1]!.high >= target) continue;
      const j2 = firstOf(j1 + 1, (bar) => bar.low <= entry || bar.high >= target);
      if (j2 === null || j2 > j1 + 8 || s[j2]!.low <= entry || s[j2]!.close <= trail || j2 + 4 > last) continue;
      const j3 = firstOf(j2 + 1, (bar) => bar.low <= trail);
      const stopped = j3 !== null && j3 <= j2 + 3;
      const evening = (j: number) => s[j]!.time + 18 * HOUR;
      const bracket = randomUUID();
      const placedAt = evening(k - 1);
      const measured = ((qty * risk) / nav) * 100;
      const leg = (role: LabOrder['role'], orderType: LabOrder['orderType'], price: number | null, size: number, at: number, id = `${bracket}-${role}`, inBracket = bracket): LabOrder => ({
        id, symbol, currency: 'USD', side: 'LONG', role, orderType, price, qty: size, bracket: inBracket, status: 'filled', placedAt: at, filledAt: null, decision: null,
      });
      const entryLeg = { ...leg('entry', 'LMT', entry, qty, placedAt), filledAt: s[k]!.time, decision: {
        thesis: `pullback MM20 : ${symbol} revient sur sa moyenne à 20 après trois barres de repli calme, au-dessus de la MM60 depuis trois mois ; reprise du plus haut de la veille.`,
        invalidation: `Clôture sous ${formatQuote(stop0)}, le plus bas de la barre d’entrée.`,
        setup: 'pullback MM20', strategyVersion: 2, riskPct: null, stop: stop0, target,
        checks: [{ kind: 'TRADE_RISK_PCT' as const, measured, limit: DEFAULT_LIMIT_CONFIG.limits.TRADE_RISK_PCT, state: 'near' as const }],
      } };
      // The ledger cut the stop to the half the target left: its last size.
      const stopLeg = { ...leg('stop', 'STP', trail, qty / 2, placedAt), status: stopped ? 'filled' as const : 'cancelled' as const };
      const targetLeg = { ...leg('target', 'LMT', target, qty / 2, placedAt), filledAt: s[j2]!.time };
      const fill = (order: LabOrder, side: 'BUY' | 'SELL', size: number, price: number, at: number): SeedFill =>
        ({ execId: `${order.id}.${at}`, symbol, currency: 'USD', side, qty: size, price, executedAt: at, fxToBase: 1, commission: LAB_COMMISSION, orderId: order.id, bracket: order.bracket, role: order.role });
      const out: SeedTrades & { end: number } = {
        orders: [entryLeg, stopLeg, targetLeg],
        fills: [fill(entryLeg, 'BUY', qty, entry, s[k]!.time), fill(targetLeg, 'SELL', qty / 2, round(Math.max(s[j2]!.open, target)), s[j2]!.time)],
        changes: [
          { orderId: stopLeg.id, at: evening(j1), change: 'price', before: stop0, after: entry },
          { orderId: targetLeg.id, at: evening(j1), change: 'qty', before: qty, after: qty / 2 },
          { orderId: stopLeg.id, at: evening(j2), change: 'price', before: entry, after: trail },
        ],
        closes: [],
        end: j2 + 4,
      };
      if (stopped) {
        stopLeg.filledAt = s[j3!]!.time;
        out.fills.push(fill(stopLeg, 'SELL', qty / 2, round(Math.min(s[j3!]!.open, trail - tick)), s[j3!]!.time));
        return { ...out, end: j3! };
      }
      const closeLeg = { ...leg('target', 'MKT', null, qty / 2, evening(j2 + 3), `close-${bracket}-target`, `close-${bracket}`), filledAt: s[j2 + 4]!.time };
      out.orders.push(closeLeg);
      out.changes.push({ orderId: stopLeg.id, at: evening(j2 + 3), change: 'cancel', before: null, after: null });
      out.fills.push(fill(closeLeg, 'SELL', qty / 2, round(s[j2 + 4]!.open - tick), s[j2 + 4]!.time));
      out.closes.push({ at: evening(j2 + 3), summary: `${symbol} : moitié prise à l’objectif, le reste clôturé avant la publication de jeudi.`, note: `Clôture du reste de ${symbol} : publication dans trois séances, et le setup interdit de la porter. Stop à +1 R jusque-là ; je sors à l’ouverture plutôt que de parier sur le chiffre.` });
      return out;
    }
  }
  return null;
}

// The NAV at every close: the cash the fills left, plus what is held at that bar's close.
function labEquity(bars: Map<string, Bar[]>, times: readonly number[], fills: readonly SeedFill[]) {
  return times.map((time) => {
    const done = fills.filter((f) => f.executedAt <= time);
    const cash = LAB_CAPITAL + done.reduce((sum, f) => sum + (f.side === 'SELL' ? 1 : -1) * f.qty * f.price - (f.commission ?? 0), 0);
    const held = new Map<string, number>();
    for (const f of done) held.set(f.symbol, (held.get(f.symbol) ?? 0) + (f.side === 'BUY' ? f.qty : -f.qty));
    const value = [...held].reduce((sum, [symbol, qty]) => sum + qty * (bars.get(symbol)!.find((bar) => bar.time === time)?.close ?? 0), 0);
    return { time, nav: round(cash + value), cash: round(cash) };
  });
}

export function seedLab(labPath: string, now = Date.now()): void {
  const db = openDatabase(labPath);
  const lab = createLabStore(db);
  const bars = new Map<string, Bar[]>();
  for (const fixture of UNIVERSE.filter((f) => LAB_SYMBOLS.includes(f.symbol))) {
    const series = demoHistory(fixture, '1D', LAB_HISTORY_END);
    bars.set(fixture.symbol, series);
    lab.symbols.upsert({ symbol: fixture.symbol, name: fixture.name, currency: 'USD', exchange: fixture.exchange, minTick: fixture.minTick });
    lab.bars.insert(fixture.symbol, series);
    lab.symbols.harvested(fixture.symbol, now);
  }
  const allBars = bars.get('AAPL')!;
  // The research run's clock: the last bar before the holdout.
  const clockIndex = allBars.findLastIndex((bar) => bar.time < LAB_HOLDOUT_FROM);
  const startIndex = clockIndex - LAB_EVERY * (LAB_TRADES + 2) - 30;
  const startTime = allBars[startIndex]!.time;
  const clock = allBars[clockIndex]!.time;
  const runId = randomUUID();
  const revisedAt = allBars[startIndex + LAB_EVERY * 6]!.time;
  const picks = Array.from({ length: LAB_TRADES }, (_, i) => {
    const k = startIndex + LAB_EVERY * i + 2;
    const version = allBars[k]!.time < revisedAt ? 1 : 2;
    return { symbol: LAB_SYMBOLS[i % LAB_SYMBOLS.length]!, k, version, setup: LAB_SETUPS[version === 2 ? i % 2 : i % LAB_SETUPS.length]!, kept: i >= LAB_OLD_TRADES, logged: i >= LAB_OLD_TRADES };
  });
  const research = labTrades(bars, picks);
  const lastTrade = startIndex + LAB_EVERY * LAB_TRADES;
  const navNow = labEquity(bars, [allBars[lastTrade]!.time], research.fills)[0]!.nav;
  const managed = managedTrade(bars, lastTrade + 2, clockIndex - 20, navNow);
  if (managed) for (const key of ['orders', 'fills', 'changes', 'closes'] as const) (research[key] as unknown[]).push(...managed[key]);
  // The change log started with the fourth trade: the orders before it were marked then, as the migration does.
  const logStart = picks[LAB_OLD_TRADES]!.k - 1;
  const fx = { EUR: 1.08, USD: 1, HKD: 0.13 };
  const equity = labEquity(bars, allBars.slice(startIndex, clockIndex + 1).map((bar) => bar.time), research.fills);
  lab.runs.create({
    id: runId, name: LAB_RUN_NAME, createdAt: now - 3 * DAY, capital: LAB_CAPITAL, baseCurrency: 'USD', fxToBase: fx, startTime, endTime: LAB_HOLDOUT_FROM - 1, clock, status: 'done',
    turns: 42, maxTurns: 300, limits: DEFAULT_LIMIT_CONFIG, strategyVersion: 2, cash: equity.at(-1)!.cash, turnOpenedAt: null, notice: null, blind: false, source: null,
  });
  for (const order of research.orders) lab.orders.insert(runId, order);
  for (const fill of research.fills) lab.fills.insert(runId, fill);
  for (const order of research.orders.slice(0, 3 * LAB_OLD_TRADES)) lab.changes.record(runId, { orderId: order.id, at: allBars[logStart]!.time + 18 * HOUR, change: 'log_start', before: null, after: null });
  for (const change of research.changes) lab.changes.record(runId, change);
  for (const point of equity) lab.equity.record(runId, point);
  lab.strategy.write(runId, { version: 1, writtenAt: startTime, body: LAB_STRATEGY_V1, reason: 'Première version : trois setups de continuation, 1 % de risque.' });
  lab.strategy.write(runId, { version: 2, writtenAt: revisedAt, body: LAB_STRATEGY_V2, reason: 'Revue : le retest de support retiré, la gestion des pullbacks écrite.', rules: LAB_RULES_V2 });
  lab.notes.write(runId, { id: randomUUID(), writtenAt: revisedAt, kind: 'review', body: 'Revue : six trades, trop peu pour trancher sur un chiffre. Le retest de support se fait sortir dans la séance ; je le retire plutôt que de lui chercher un meilleur stop. Version 2 écrite.' });
  lab.notes.write(runId, { id: randomUUID(), writtenAt: allBars[clockIndex - 8]!.time, kind: 'lesson', body: 'Une entrée la veille d’une publication n’est jamais un pullback : le moteur la refuse, et il a raison.' });
  // A note is dated by the run's clock, which stands still through its turn: here the last turn's start.
  lab.notes.write(runId, { id: randomUUID(), writtenAt: allBars[clockIndex - 6]!.time, kind: 'turn', body: 'Aucun setup propre aujourd’hui : NVDA tendu à 3 % de sa moyenne, META sous sa zone de valeur. Réveil dans cinq barres.' });
  // The turns Hermes closed a trade in, numbered on the way to the last three, then those.
  research.closes.forEach((close, i) => {
    const n = 28 + i;
    lab.turns.open(runId, { n, clockStart: close.at, openedAt: now - (60 - n) * HOUR });
    lab.turns.end(runId, n, { clockEnd: close.at + DAY, wake: { onFill: true }, summary: close.summary, endedAt: now - (60 - n) * HOUR + 4 * 60_000, events: [] });
    lab.notes.write(runId, { id: randomUUID(), writtenAt: close.at, kind: 'turn', body: close.note });
  });
  for (const n of [40, 41, 42]) {
    const from = allBars[clockIndex - (43 - n) * 5]!.time;
    const to = allBars[clockIndex - (42 - n) * 5]!.time;
    lab.turns.open(runId, { n, clockStart: from, openedAt: now - (43 - n) * HOUR });
    lab.turns.end(runId, n, { clockEnd: to, wake: { bars: 5 }, summary: n === 42 ? 'Rien à faire, réveil dans cinq barres.' : 'Position tenue, stop remonté.', endedAt: now - (43 - n) * HOUR + 3 * 60_000, events: [] });
  }

  // Version 2's holdout: the half-year research never saw, played once with the strategy frozen.
  const holdoutId = randomUUID();
  const holdoutStart = clockIndex + 1;
  const holdoutPicks = Array.from({ length: LAB_HOLDOUT_TRADES }, (_, i) => ({ symbol: LAB_SYMBOLS[(i + 2) % LAB_SYMBOLS.length]!, k: holdoutStart + 2 + 15 * i, version: 1, setup: LAB_SETUPS[i % 2]!, kept: true, logged: true }));
  const holdout = labTrades(bars, holdoutPicks);
  const holdoutEquity = labEquity(bars, allBars.slice(holdoutStart).map((bar) => bar.time), holdout.fills);
  lab.runs.create({
    id: holdoutId, name: LAB_HOLDOUT_NAME, createdAt: now - 2 * DAY, capital: LAB_CAPITAL, baseCurrency: 'USD', fxToBase: fx, startTime: allBars[holdoutStart]!.time, endTime: null, clock: allBars.at(-1)!.time, status: 'done',
    turns: 31, maxTurns: 300, limits: DEFAULT_LIMIT_CONFIG, strategyVersion: 1, cash: holdoutEquity.at(-1)!.cash, turnOpenedAt: null, notice: 'Fin de l’historique récolté.', blind: false, source: { runId, version: 2 },
  });
  for (const order of holdout.orders) lab.orders.insert(holdoutId, order);
  for (const fill of holdout.fills) lab.fills.insert(holdoutId, fill);
  for (const change of holdout.changes) lab.changes.record(holdoutId, change);
  for (const point of holdoutEquity) lab.equity.record(holdoutId, point);
  lab.strategy.write(holdoutId, { version: 1, writtenAt: allBars[holdoutStart]!.time, body: LAB_STRATEGY_V2, reason: `Reprise de la stratégie v2 du run « ${LAB_RUN_NAME} », pour un contre-test sur une autre période.`, rules: LAB_RULES_V2 });
  db.close();
}

// Hermes' Elliott analysis of NVDA, two hours old, in the desk's shape: the AI tab shows it folded.
const ANALYSIS = [
  'NVDA finit sa quatrième vague : repli en trois temps sur la moyenne à cinquante jours, biais haussier à trois semaines.',
  '## En bref',
  '- Le repli depuis le sommet d’octobre se lit en zigzag, pas en impulsion : une correction, pas un retournement.',
  '- L’oscillateur fait un creux moins profond que le précédent : la pression vendeuse s’épuise.',
  '- Le volume des trois dernières séances est sous sa moyenne : personne ne vend la baisse.',
  '## Niveaux',
  '- 104,90 — creux de la vague 2, invalidation',
  '- 112,00 — moyenne à cinquante jours, zone d’achat',
  '- 121,50 — sommet de la vague 3, premier objectif',
  '- 128–131 — extension de la vague 5',
  '## Scénarios',
  '- Haussier : clôture au-dessus de 115,20 sur volume, vague 5 vers 128–131.',
  '- Baissier : clôture sous 104,90, la hausse depuis avril n’était qu’une correction.',
  '- Je favorise le haussier : zigzag propre, divergence de l’oscillateur, moyenne qui tient.',
  '## À surveiller',
  '- La séance de jeudi : publication des résultats, pas d’entrée la veille.',
  '## Détail',
  'Impulsion depuis 86,20 validée sur les deux échelles : 1 à 104,30, 2 à 94,80 (61,8 % de 1), 3 à 121,50 (1,65 × 1), 4 en zigzag a 113,40 b 118,10 c 110,20 (38,2 % de 3, entre dans la 4 de 3). EWO : pic +9,4 sur la 3, creux −2,1 sur la 4 contre −5,8 en juin : divergence. Volume relatif 0,7× sur trois séances. Confiance moyenne : la 4 peut s’étirer en plat.',
].join('\n');

// The same analysis as Hermes writes it on an English desk (SHOWCASE_LANG=en).
const ANALYSIS_EN = [
  'NVDA is finishing its fourth wave: a three-leg pullback to the fifty-day average, bullish bias over three weeks.',
  '## In short',
  '- The drop from the October top reads as a zigzag, not an impulse: a correction, not a reversal.',
  '- The oscillator makes a shallower low than the previous one: the selling pressure is fading.',
  '- Volume over the last three sessions is below its average: nobody is selling the dip.',
  '## Levels',
  '- 104.90 — low of wave 2, invalidation',
  '- 112.00 — fifty-day average, buying zone',
  '- 121.50 — top of wave 3, first target',
  '- 128–131 — wave 5 extension',
  '## Scenarios',
  '- Bullish: a close above 115.20 on volume, wave 5 towards 128–131.',
  '- Bearish: a close below 104.90, the rise since April was only a correction.',
  '- I favour the bullish one: clean zigzag, oscillator divergence, the average holds.',
  '## What to watch',
  '- Thursday’s session: earnings release, no entry the day before.',
  '## Detail',
  'Impulse from 86.20 confirmed on both scales: 1 at 104.30, 2 at 94.80 (61.8% of 1), 3 at 121.50 (1.65 × 1), 4 as a zigzag a 113.40 b 118.10 c 110.20 (38.2% of 3, inside the 4 of 3). EWO: peak +9.4 on 3, low −2.1 on 4 against −5.8 in June: divergence. Relative volume 0.7× over three sessions. Medium confidence: the 4 may stretch into a flat.',
].join('\n');

// Enough daily calls for Hermes' record to give rates (shared/analysis-record.ts: five at least), a few of them wrong.
const PAST_CALLS = [
  { symbol: 'AAPL', daysBack: 48, bias: 'haussier' },
  { symbol: 'MSFT', daysBack: 40, bias: 'baissier' },
  { symbol: 'TSLA', daysBack: 64, bias: 'haussier' },
  { symbol: 'AMZN', daysBack: 32, bias: 'baissier' },
  { symbol: 'META', daysBack: 56, bias: 'haussier' },
  { symbol: 'NVDA', daysBack: 56, bias: 'haussier' },
  { symbol: 'AIR', daysBack: 48, bias: 'haussier' },
  { symbol: 'AAPL', daysBack: 25, bias: 'haussier' },
  { symbol: 'META', daysBack: 25, bias: 'haussier' },
  { symbol: 'MSFT', daysBack: 64, bias: 'haussier' },
] as const;
const CALL_STOP = 0.05;
const CALL_TARGET = 0.08;
const callAnswer = (lang: 'fr' | 'en', symbol: string, long: boolean) =>
  lang === 'en'
    ? long
      ? `${symbol}: the pullback held the fifty-day average, bullish bias over three weeks.`
      : `${symbol}: lower highs under the fifty-day average, bearish bias over three weeks.`
    : long
      ? `${symbol} : le repli tient sur la moyenne à cinquante jours, biais haussier à trois semaines.`
      : `${symbol} : plus hauts décroissants sous la moyenne à cinquante jours, biais baissier à trois semaines.`;
const callInvalidation = (lang: 'fr' | 'en', long: boolean, stop: number) =>
  lang === 'en' ? `A close ${long ? 'below' : 'above'} ${formatQuote(stop)}.` : `Clôture ${long ? 'sous' : 'au-dessus de'} ${formatQuote(stop)}.`;

export function seedAnalysis(listsPath: string, now = Date.now(), lang: 'fr' | 'en' = 'fr'): void {
  const db = openDatabase(listsPath);
  const analyses = createAnalysisStore(db);
  const asked = analyses.create({ symbol: 'NVDA', period: '1D', kind: 'elliott', question: '', indicators: [{ name: 'MA', params: [20, 50] }, { name: 'VOLB', params: [20, 30, 0, 3, 0.25] }], visible: null, session: 'regular' }, now - 2 * HOUR);
  analyses.record(asked.id, { answer: lang === 'en' ? ANALYSIS_EN : ANALYSIS, bias: 'haussier', chosenIndicators: [{ name: 'EWO', params: [5, 35] }, { name: 'VOLB', params: [20, 30, 0, 3, 0.25] }], drawingIds: [], plan: { entry: 112, stop: 104.9, target: 128, invalidation: lang === 'en' ? 'A close below 104.90.' : 'Clôture sous 104,90.' } }, now - 2 * HOUR + 6 * 60_000);
  // His past calls, scored as the engine scores them, on the simulated broker's daily bars and its S&P 500.
  const spx = demoHistory(UNIVERSE.find((f) => f.symbol === 'SPX.IND')!, '1D', now);
  for (const call of PAST_CALLS) {
    const bars = demoHistory(UNIVERSE.find((f) => f.symbol === call.symbol)!, '1D', now);
    const day = bars[bars.length - 1 - call.daysBack]!;
    const at = day.time + 15 * HOUR;
    const long = call.bias === 'haussier';
    const stop = round(day.close * (long ? 1 - CALL_STOP : 1 + CALL_STOP));
    const plan = { entry: round(day.close), stop, target: round(day.close * (long ? 1 + CALL_TARGET : 1 - CALL_TARGET)), invalidation: callInvalidation(lang, long, stop) };
    const done = analyses.create({ symbol: call.symbol, period: '1D', kind: 'standard', question: '', indicators: [{ name: 'MA', params: [20, 50] }], visible: null, session: 'regular' }, at);
    analyses.record(done.id, { answer: callAnswer(lang, call.symbol, long), bias: call.bias, chosenIndicators: [], drawingIds: [], plan }, at + 5 * 60_000);
    analyses.score(done.id, outcomeOf(bars, spx, at, plan));
  }
  db.close();
}
