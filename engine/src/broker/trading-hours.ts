import type { QuoteSession } from '../../../shared/schemas.ts';
import { pad, zonedParts, zonedTime } from '../../../shared/time.ts';

// A contract's regular hours as IBKR gives them ("20261113:0930-20261113:1600;20261114:CLOSED;…", in the exchange's
// zone), day by day as instants; null for a day closed. `day`: for a stock trading at night too, the minutes of its
// zone its day's hours (pre-market, regular session, after-hours) run between; a trade outside them is the night's.
export type TradingHours = { zone: string; days: Map<string, { start: number; end: number } | null>; day?: { from: number; to: number } };

// US stocks trade 23 hours since 6 Dec. 2026 (Nasdaq, NYSE Arca): the night from 21:00 to 04:00 New York, then the day
// from 04:00 to 20:00, an hour's pause after it. IBKR's SMART line carries both, its trading hours run from 21:00 to
// 20:00 as one. ponytail: the day's bounds fixed; read them from the primary exchange's trading hours (Nasdaq gives
// the night and the day as two segments) if the exchanges move them.
const US_DAY = { from: 4 * 60, to: 20 * 60 };

const SEGMENT = /^(\d{4})(\d{2})(\d{2}):(\d{4})-(\d{4})(\d{2})(\d{2}):(\d{4})$/;
const CLOSED = /^(\d{8}):CLOSED$/;
const instant = (zone: string, y: string, m: string, d: string, hhmm: string) => zonedTime(zone, Number(y), Number(m), Number(d), Number(hhmm.slice(0, 2)), Number(hhmm.slice(2)));

export function tradingHours(text: string | undefined, zone: string | undefined): TradingHours | null {
  if (!text || !zone) return null;
  const days = new Map<string, { start: number; end: number } | null>();
  for (const segment of text.split(';')) {
    const closed = CLOSED.exec(segment);
    if (closed) {
      days.set(closed[1]!, null);
      continue;
    }
    const m = SEGMENT.exec(segment);
    if (!m) continue;
    const [y1, m1, d1, t1, y2, m2, d2, t2] = m.slice(1) as [string, string, string, string, string, string, string, string];
    days.set(`${y1}${m1}${d1}`, { start: instant(zone, y1, m1, d1, t1), end: instant(zone, y2, m2, d2, t2) });
  }
  return days.size > 0 ? { zone, days } : null;
}

// The hours a quote's session is read against, from IBKR's contract details. A stock's are its liquid hours, the
// exchange's regular session. A future's are the whole of its trading hours: it quotes all along them (Globex runs from
// 17:00 to 16:00 Central), and the liquid hours IBKR gives it are Wall Street's, which would show it in pre-market all
// morning (23 Nov. 2026). A US stock's carry its day's bounds. Security types as @stoqey/ib's SecType spells them.
export function sessionHoursOf(detail: { contract: { secType?: string; currency?: string }; tradingHours?: string; liquidHours?: string; timeZoneId?: string }) {
  const { secType, currency } = detail.contract;
  const hours = tradingHours(secType === 'FUT' || secType === 'CONTFUT' ? detail.tradingHours : detail.liquidHours, detail.timeZoneId);
  return hours && secType === 'STK' && currency === 'USD' ? { ...hours, day: US_DAY } : hours;
}

// The end of the regular session on a bar's day: a daily bar's date (IBKR stamps it at midnight UTC), an intraday bar's
// day in the exchange's zone; null for a day closed or beyond the hours IBKR gave.
export function regularEnd(hours: TradingHours, time: number, daily: boolean): number | null {
  const p = zonedParts(time, daily ? 'UTC' : hours.zone);
  return hours.days.get(`${p.year}${pad(p.month)}${pad(p.day)}`)?.end ?? null;
}

// The session a trade belongs to: the night's outside a stock's day hours, else within a day's regular hours, before
// them or after (a day closed counts as after the last session). Null for a day IBKR's hours do not reach: they are to
// be asked again.
export function sessionAt(hours: TradingHours, at: number): QuoteSession | null {
  if (hours.day) {
    const { hour, minute } = zonedParts(at, hours.zone);
    const minutes = hour * 60 + minute;
    if (minutes < hours.day.from || minutes >= hours.day.to) return 'overnight';
  }
  for (const day of hours.days.values()) if (day && at >= day.start && at < day.end) return 'regular';
  const p = zonedParts(at, hours.zone);
  const key = `${p.year}${pad(p.month)}${pad(p.day)}`;
  if (!hours.days.has(key)) return null;
  const day = hours.days.get(key);
  return day && at < day.start ? 'pre' : 'post';
}
