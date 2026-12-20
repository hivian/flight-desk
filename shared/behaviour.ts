import { formatPct } from './format.ts';
import { msg, t } from './i18n.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS, zonedParts } from './time.ts';

// The trader's habits, read from the closed trades: how long they hold, when they enter, how many trades a day, how
// fast they come back after a loss, and how much the tails weigh. The desk shows them in Performance, Hermes reads
// them for its weekly review, and the ticket warns from them.
export type ClosedTrade = { symbol: string; openedAt: number; closedAt: number; pnl: number };
export type Cut = { label: string; trades: number; wins: number; pnl: number };
export type Behaviour = {
  // By time held, the buckets in order, empty ones included.
  holds: Cut[];
  // By the Paris hour the trade opened, the hours traded only.
  hours: Cut[];
  // Trades a day: the median, the busiest day, the busy days (BUSY_DAY and more) against the quiet ones (QUIET_DAY and fewer).
  days: { median: number; max: number; busy: Cut; quiet: Cut };
  // Trades opened on a stock within REENTRY_MS of a loss on it.
  reentry: Cut;
  // The TAIL_SHARE largest wins and losses, and the result without the losses.
  tails: { count: number; wins: number; losses: number; without: number };
};

const REENTRY_MS = 15 * MINUTE_MS;
export const BUSY_DAY = 10;
export const QUIET_DAY = 3;
const TAIL_SHARE = 0.05;
const HOLD_BUCKETS: { label: string; under: number }[] = [
  { label: msg('< 15 min'), under: 15 * MINUTE_MS },
  { label: msg('15 min – 2 h'), under: 2 * HOUR_MS },
  { label: msg('2 h – 1 j'), under: DAY_MS },
  { label: msg('1 – 5 j'), under: 5 * DAY_MS },
  { label: msg('> 5 j'), under: Number.POSITIVE_INFINITY },
];

const cut = (label: string, trades: readonly ClosedTrade[]): Cut => ({ label, trades: trades.length, wins: trades.filter((t) => t.pnl > 0).length, pnl: trades.reduce((s, t) => s + t.pnl, 0) });
export const winRate = ({ trades, wins }: Cut): number | null => (trades > 0 ? wins / trades : null);
const parisHour = (at: number) => zonedParts(at).hour;
const parisDay = (at: number) => {
  const { year, month, day } = zonedParts(at);
  return `${year}-${month}-${day}`;
};

// The upper middle value of an even count, not the mean of the two: a count of days or trades stays a whole number.
const upperMedian = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)]!;
};

// The trades opened within REENTRY_MS of a losing close on the same stock.
function reentries(trades: readonly ClosedTrade[]): ClosedTrade[] {
  const byTime = [...trades].sort((a, b) => a.openedAt - b.openedAt);
  return byTime.filter((trade) => byTime.some((before) => before !== trade && before.symbol === trade.symbol && before.pnl < 0 && before.closedAt <= trade.openedAt && trade.openedAt - before.closedAt < REENTRY_MS));
}

export function behaviourOf(trades: readonly ClosedTrade[]): Behaviour {
  const held = (trade: ClosedTrade) => trade.closedAt - trade.openedAt;
  let floor = 0;
  const holds = HOLD_BUCKETS.map(({ label, under }) => {
    const bucket = cut(label, trades.filter((trade) => held(trade) >= floor && held(trade) < under));
    floor = under;
    return bucket;
  });
  const byHour = new Map<number, ClosedTrade[]>();
  for (const trade of trades) byHour.set(parisHour(trade.openedAt), [...(byHour.get(parisHour(trade.openedAt)) ?? []), trade]);
  const hours = [...byHour].sort((a, b) => a[0] - b[0]).map(([hour, of]) => cut(`${hour}`, of));
  const byDay = new Map<string, ClosedTrade[]>();
  for (const trade of trades) byDay.set(parisDay(trade.openedAt), [...(byDay.get(parisDay(trade.openedAt)) ?? []), trade]);
  const dayCounts = [...byDay.values()].map((of) => of.length);
  const days = {
    median: upperMedian(dayCounts),
    max: Math.max(0, ...dayCounts),
    busy: cut(msg('Journées à {count} trades et plus'), [...byDay.values()].filter((of) => of.length >= BUSY_DAY).flat()),
    quiet: cut(msg('Journées à {count} trades et moins'), [...byDay.values()].filter((of) => of.length <= QUIET_DAY).flat()),
  };
  const count = Math.max(1, Math.round(trades.length * TAIL_SHARE));
  const ranked = [...trades].sort((a, b) => b.pnl - a.pnl);
  const sum = (of: readonly ClosedTrade[]) => of.reduce((s, trade) => s + trade.pnl, 0);
  return {
    holds,
    hours,
    days,
    reentry: cut(msg('Rentrées sous 15 min après une perte'), reentries(trades)),
    tails: trades.length === 0 ? { count: 0, wins: 0, losses: 0, without: 0 } : { count, wins: sum(ranked.slice(0, count)), losses: sum(ranked.slice(-count)), without: sum(ranked.slice(0, trades.length - count)) },
  };
}

// The ticket's cautions before an order on `symbol` now: a loss just closed on it, or an hour of the day where the
// trader's own record trails. Said from the trader's figures, never from a rule of thumb.
const CAUTION_MIN_TRADES = 30;
const CAUTION_GAP = 0.1;
export function tradeCautions(trades: readonly ClosedTrade[], symbol: string, now: number): string[] {
  const cautions: string[] = [];
  const lost = trades.filter((trade) => trade.symbol === symbol && trade.pnl < 0 && now - trade.closedAt < REENTRY_MS).sort((a, b) => b.closedAt - a.closedAt)[0];
  if (lost) {
    const minutes = Math.max(1, Math.floor((now - lost.closedAt) / MINUTE_MS));
    const again = cut('', reentries(trades));
    cautions.push(
      again.trades >= CAUTION_MIN_TRADES
        ? t('{symbol} : perte soldée il y a {minutes} min. Tes rentrées sous 15 min gagnent {rate} du temps, sur {count} trades.', { symbol, minutes, rate: formatPct((winRate(again) ?? 0) * 100, 0), count: again.trades })
        : t('{symbol} : perte soldée il y a {minutes} min. Attends que la lecture soit neuve.', { symbol, minutes }),
    );
  }
  const all = cut('', trades);
  const hour = cut('', trades.filter((trade) => parisHour(trade.openedAt) === parisHour(now)));
  if (hour.trades >= CAUTION_MIN_TRADES && (winRate(hour) ?? 1) <= (winRate(all) ?? 0) - CAUTION_GAP) {
    cautions.push(t('Entrée à {hour} h : {rate} de réussite sur {count} de tes trades, contre {overall} en tout.', { hour: parisHour(now), rate: formatPct((winRate(hour) ?? 0) * 100, 0), count: hour.trades, overall: formatPct((winRate(all) ?? 0) * 100, 0) }));
  }
  return cautions;
}
