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
export const LAB_RUN_NAME = process.env.SHOWCASE_LANG === 'en' ? 'Replay 2024' : 'Rejeu 2024';
const LAB_CAPITAL = 10_000;
const LAB_COMMISSION = 1;
// Every twelfth bar an entry, held six bars at most, the stop 2.5 % under, the target 5 % over.
const LAB_EVERY = 12;
const LAB_HOLD = 6;
const LAB_STOP = 0.025;
const LAB_TARGET = 0.05;
const LAB_TRADES = 10;
const LAB_SETUPS = ['pullback MM20', 'cassure de range', 'retest de support'];
const LAB_STRATEGY_V1 = `## Setups
- **pullback MM20** : tendance haussière sur 60 séances, repli de trois à cinq barres sur la moyenne à 20, entrée sur la première barre qui reprend le plus haut de la veille.
- **cassure de range** : vingt séances sans nouveau plus haut, cassure en clôture sur volume supérieur à 1,5 fois la moyenne.
- **retest de support** : retour sur un creux tenu deux fois, barre de rejet, entrée au-dessus de son plus haut.

## Risque
1 % du NAV par trade, stop sous la barre d'entrée, objectif à deux fois le risque. Deux positions au plus, jamais la même valeur deux fois.`;
const LAB_STRATEGY_V2 = `${LAB_STRATEGY_V1}

## Révision 2
Le retest de support perd : trois trades, −0,4 R de moyenne, deux stops touchés dans la séance. Retiré. Les pullbacks font l'essentiel : 1,2 R de moyenne sur cinq, gardés tels quels.`;

export function seedLab(labPath: string, now = Date.now()): void {
  const db = openDatabase(labPath);
  const lab = createLabStore(db);
  const bars = new Map<string, Bar[]>();
  for (const fixture of UNIVERSE.filter((f) => LAB_SYMBOLS.includes(f.symbol))) {
    const series = demoHistory(fixture, '1D', now);
    bars.set(fixture.symbol, series);
    lab.symbols.upsert({ symbol: fixture.symbol, name: fixture.name, currency: 'USD', exchange: fixture.exchange, minTick: fixture.minTick });
    lab.bars.insert(fixture.symbol, series);
    lab.symbols.harvested(fixture.symbol, now);
  }
  const clockBars = bars.get('AAPL')!;
  const startIndex = Math.max(1, clockBars.length - 1 - LAB_EVERY * (LAB_TRADES + 2));
  const startTime = clockBars[startIndex]!.time;
  const clock = clockBars.at(-1)!.time;
  const runId = randomUUID();
  const revisedAt = clockBars[startIndex + LAB_EVERY * 6]!.time;
  // Each bracket on its stock's bars: in at the open, out at the stop, the target or the close six bars later.
  type Closed = { symbol: string; qty: number; entry: number; exit: number; openedAt: number; closedAt: number };
  const closed: Closed[] = [];
  // Written once the run exists: the orders, the fills and the equity reference it.
  const orders: LabOrder[] = [];
  const fills: Parameters<typeof lab.fills.insert>[1][] = [];
  for (let i = 0; i < LAB_TRADES; i++) {
    const symbol = LAB_SYMBOLS[i % LAB_SYMBOLS.length]!;
    const series = bars.get(symbol)!;
    const k = startIndex + LAB_EVERY * i + 2;
    const entry = round(series[k]!.open);
    const stop = round(entry * (1 - LAB_STOP));
    const target = round(entry * (1 + LAB_TARGET));
    const qty = Math.max(1, Math.floor((LAB_CAPITAL * 0.01) / (entry - stop)));
    let exit = round(series[k + LAB_HOLD]!.close);
    let exitAt = series[k + LAB_HOLD]!.time;
    let exitRole: 'stop' | 'target' | null = null;
    for (let j = k + 1; j <= k + LAB_HOLD; j++) {
      const bar = series[j]!;
      if (bar.low <= stop) {
        [exit, exitAt, exitRole] = [stop, bar.time, 'stop'];
        break;
      }
      if (bar.high >= target) {
        [exit, exitAt, exitRole] = [target, bar.time, 'target'];
        break;
      }
    }
    const bracket = randomUUID();
    const version = series[k]!.time < revisedAt ? 1 : 2;
    const setup = LAB_SETUPS[version === 2 ? i % 2 : i % LAB_SETUPS.length]!;
    const leg = (role: LabOrder['role'], orderType: LabOrder['orderType'], price: number, status: LabOrder['status'], filledAt: number | null, decision: LabOrder['decision']): LabOrder => ({
      id: randomUUID(), symbol, currency: 'USD', side: 'LONG', role, orderType, price, qty, bracket, status, placedAt: series[k - 1]!.time + 18 * HOUR, filledAt, decision,
    });
    const entryLeg = leg('entry', 'LMT', entry, 'filled', series[k]!.time, {
      thesis: `${setup} : ${symbol} reprend le plus haut de la veille après un repli de trois barres, volume en hausse.`,
      invalidation: `Clôture sous ${formatQuote(stop)}.`,
      setup,
      strategyVersion: version,
      riskPct: 1,
      checks: [],
    });
    const stopLeg = leg('stop', 'STP', stop, exitRole === 'stop' ? 'filled' : 'cancelled', exitRole === 'stop' ? exitAt : null, null);
    const targetLeg = leg('target', 'LMT', target, exitRole === 'target' ? 'filled' : 'cancelled', exitRole === 'target' ? exitAt : null, null);
    orders.push(entryLeg, stopLeg, targetLeg);
    const out = exitRole === 'stop' ? stopLeg : targetLeg;
    const fill = (execId: string, side: 'BUY' | 'SELL', price: number, executedAt: number, order: LabOrder) =>
      ({ execId, symbol, currency: 'USD' as const, side, qty, price, executedAt, fxToBase: 1, commission: LAB_COMMISSION, orderId: order.id, bracket, role: order.role }) as const;
    fills.push(fill(`${bracket}-in`, 'BUY', entry, series[k]!.time + HOUR, entryLeg), fill(`${bracket}-out`, 'SELL', exit, exitAt + 2 * HOUR, out));
    closed.push({ symbol, qty, entry, exit, openedAt: series[k]!.time, closedAt: exitAt });
  }
  // The NAV at every close from the start: cash plus the open trade at that bar's close.
  let cash = LAB_CAPITAL;
  const equity: { time: number; nav: number; cash: number }[] = [];
  for (let b = startIndex; b < clockBars.length; b++) {
    const time = clockBars[b]!.time;
    const realised = closed.filter((trade) => trade.closedAt <= time).reduce((sum, trade) => sum + trade.qty * (trade.exit - trade.entry) - 2 * LAB_COMMISSION, 0);
    const open = closed.filter((trade) => trade.openedAt <= time && trade.closedAt > time);
    const unrealised = open.reduce((sum, trade) => sum + trade.qty * ((bars.get(trade.symbol)!.find((bar) => bar.time === time)?.close ?? trade.entry) - trade.entry), 0);
    const held = open.reduce((sum, trade) => sum + trade.qty * trade.entry, 0);
    cash = LAB_CAPITAL + realised;
    equity.push({ time, nav: round(cash + unrealised), cash: round(cash - held) });
  }
  const fx = { EUR: 1.08, USD: 1, HKD: 0.13 };
  lab.runs.create({
    id: runId, name: LAB_RUN_NAME, createdAt: now - 3 * DAY, capital: LAB_CAPITAL, baseCurrency: 'USD', fxToBase: fx, startTime, endTime: null, clock, status: 'paused',
    turns: 42, maxTurns: 300, limits: DEFAULT_LIMIT_CONFIG, strategyVersion: 2, cash: round(cash), turnOpenedAt: null, notice: null, blind: false, source: null,
  });
  for (const order of orders) lab.orders.insert(runId, order);
  for (const fill of fills) lab.fills.insert(runId, fill);
  for (const point of equity) lab.equity.record(runId, point);
  lab.strategy.write(runId, { version: 1, writtenAt: startTime, body: LAB_STRATEGY_V1, reason: 'Première version : trois setups de continuation, 1 % de risque.' });
  lab.strategy.write(runId, { version: 2, writtenAt: revisedAt, body: LAB_STRATEGY_V2, reason: 'Revue à 20 trades : le retest de support perd, retiré.' });
  lab.notes.write(runId, { id: randomUUID(), writtenAt: revisedAt, kind: 'review', body: 'Vingt trades clos : 55 % de réussite, 0,7 R de moyenne, drawdown 3,1 %. Le retest de support fait les trois pires ; les pullbacks tiennent. Version 2 écrite.' });
  lab.notes.write(runId, { id: randomUUID(), writtenAt: clockBars.at(-8)!.time, kind: 'lesson', body: 'Une entrée la veille d’une publication n’est jamais un pullback : le moteur la refuse, et il a raison.' });
  // A note is dated by the run's clock, which stands still through its turn: here the last turn's start.
  lab.notes.write(runId, { id: randomUUID(), writtenAt: clockBars.at(-6)!.time, kind: 'turn', body: 'Aucun setup propre aujourd’hui : NVDA tendu à 3 % de sa moyenne, META sous sa zone de valeur. Réveil dans cinq barres.' });
  for (const n of [40, 41, 42]) {
    const from = clockBars.at(-1 - (43 - n) * 5)!.time;
    const to = clockBars.at(-1 - (42 - n) * 5)!.time;
    lab.turns.open(runId, { n, clockStart: from, openedAt: now - (43 - n) * HOUR });
    lab.turns.end(runId, n, { clockEnd: to, wake: { bars: 5 }, summary: n === 42 ? 'Rien à faire, réveil dans cinq barres.' : 'Position tenue, stop remonté.', endedAt: now - (43 - n) * HOUR + 3 * 60_000, events: [] });
  }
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
