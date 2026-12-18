import type { TradeSummary } from '../../../shared/schemas.ts';
import { addDays, DAY_MS, parisDay, zonedParts } from '../../../shared/time.ts';

// The R of trades summed, null when none of them has one: no stop planned is not zero.
export function totalR(trades: readonly Pick<TradeSummary, 'r'>[]): number | null {
  const rs = trades.flatMap((t) => (t.r === null ? [] : [t.r]));
  return rs.length ? rs.reduce((sum, r) => sum + r, 0) : null;
}

// Stocks trade Monday to Friday.
export const TRADING_DAYS = 5;
// A trade counts on the Paris day it closed. A fill after the American close, late in the evening in New York, lands
// on a Saturday in Paris: it counts with the Friday it belongs to.
function tradingDayOf(closedAt: number): string {
  const day = parisDay(closedAt);
  const weekday = zonedParts(closedAt).weekday;
  return weekday >= TRADING_DAYS ? addDays(day, TRADING_DAYS - 1 - weekday) : day;
}

export type Month = { year: number; month: number };
// pnl in the base currency, net of commissions; r summed over the trades whose decision names a stop.
export type Total = { pnl: number; r: number | null; trades: TradeSummary[] };
export type CalendarDay = { date: string; day: number; inMonth: boolean; total: Total | null; bestOfWeek: boolean };
type CalendarWeek = { days: CalendarDay[]; total: Total | null };
type MonthCalendar = { weeks: CalendarWeek[]; total: Total | null };

export { parisDay };
export const monthOf = (timestamp: number): Month => {
  const [year, month] = parisDay(timestamp).split('-').map(Number);
  return { year: year!, month: month! - 1 };
};
export const shiftMonth = ({ year, month }: Month, by: number): Month => {
  const date = new Date(Date.UTC(year, month + by, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
};

function totalOf(trades: TradeSummary[]): Total | null {
  if (trades.length === 0) return null;
  return { pnl: trades.reduce((sum, t) => sum + t.pnl!, 0), r: totalR(trades), trades };
}

// The month's trading days, Monday to Friday, week by week, with each day's closed trades and the totals of each week
// and of the month. Days of the neighbouring months fill the first and last weeks, without their trades.
export function monthCalendar(trades: readonly TradeSummary[], { year, month }: Month): MonthCalendar {
  const byDay = new Map<string, TradeSummary[]>();
  for (const trade of trades) {
    if (trade.closedAt === null || trade.pnl === null) continue;
    const day = tradingDayOf(trade.closedAt);
    byDay.set(day, [...(byDay.get(day) ?? []), trade]);
  }
  const first = Date.UTC(year, month, 1);
  const end = Date.UTC(year, month + 1, 1);
  const weeks: CalendarWeek[] = [];
  for (let monday = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS; monday < end; monday += 7 * DAY_MS) {
    const days = Array.from({ length: TRADING_DAYS }, (_, i) => {
      const date = new Date(monday + i * DAY_MS);
      const key = date.toISOString().slice(0, 10);
      const inMonth = date.getUTCMonth() === month;
      return { date: key, day: date.getUTCDate(), inMonth, total: inMonth ? totalOf(byDay.get(key) ?? []) : null, bestOfWeek: false };
    });
    // A month starting on a weekend has no trading day in its first week.
    if (!days.some((d) => d.inMonth)) continue;
    const traded = days.filter((d) => d.total !== null);
    const best = traded.reduce<CalendarDay | null>((top, d) => (d.total!.pnl > (top?.total!.pnl ?? 0) ? d : top), null);
    if (best && traded.length > 1) best.bestOfWeek = true;
    weeks.push({ days, total: totalOf(traded.flatMap((d) => d.total!.trades)) });
  }
  return { weeks, total: totalOf(weeks.flatMap((w) => w.total?.trades ?? [])) };
}
