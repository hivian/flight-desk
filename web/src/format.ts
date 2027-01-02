import { formatCount, formatFixed, formatMoney as moneyOf, formatPct, formatPrice } from '../../shared/format.ts';
export { LOCALE } from '../../shared/text.ts';
import type { LimitChangeKind, Trail } from '../../shared/schemas.ts';
import type { TickRule } from '../../shared/risk.ts';
import { t, LOCALE } from '../../shared/text.ts';
import { isIncognito, MONEY_MASK } from './incognito.ts';

export * from '../../shared/format.ts';

// Every amount of the page passes here: the mask while the amounts are hidden (incognito.ts), the shared figure
// otherwise. The engine's own writing (alerts, Hermes) keeps the shared one.
export const formatMoney: typeof moneyOf = (value, currency, signed) => (isIncognito() ? MONEY_MASK : moneyOf(value, currency, signed));

export const LIMIT_FORMAT: Record<LimitChangeKind, (value: number) => string> = {
  TRADE_RISK_PCT: (v) => formatPct(v, 2),
  POSITION_PCT: (v) => formatPct(v, 0),
  DAY_LOSS_PCT: (v) => formatPct(v, 2),
  TRADES_PER_DAY: formatCount,
  MARGIN_CUSHION_PCT: (v) => formatPct(v, 0),
  DAY_LOCK: (v) => (v === 1 ? 'on' : 'off'),
};

// A trailing stop's distance to the price it follows.
export const trailText = (trail: Trail, tickOf: TickRule) => (trail.unit === 'amount' ? formatPrice(trail.value, tickOf) : formatPct(trail.value, 2));

const UNKNOWN = 'unknown';

export const orUnknown = <R,>(value: number, render: (value: number) => R): R | string => (Number.isFinite(value) ? render(value) : UNKNOWN);

export function formatNumberText(value: string | number): string {
  const match = /^(-?\d+)(?:\.(\d+))?(.*)$/.exec(String(value));
  if (!match) return String(value);
  const [, integer = '', decimals = '', suffix = ''] = match;
  return `${formatFixed(Number(`${integer}.${decimals || 0}`), decimals.length)}${suffix}`;
}

// Read back as the desk writes it: commas group thousands (1,234.5). Any other comma is a decimal one, typed on a French
// keypad (12,5).
const GROUPED = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;
export function parseDecimal(text: string): number | null {
  const typed = text.replace(/\s/g, '');
  const normalized = GROUPED.test(typed) ? typed.replaceAll(',', '') : typed.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return value > 0 ? value : null;
}

// Dates are kept in UTC and shown on the browser's clock. Hours run 00 to 23, as the clocks of the top bar and IBKR's
// give them: no "02:00 PM".
export type DateFormat = { format: (at: number | Date) => string };
export const dateFormat = (options: Intl.DateTimeFormatOptions): DateFormat => new Intl.DateTimeFormat(LOCALE, { hourCycle: 'h23', ...options });
export const BROWSER_TIME_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;
// A day alone ("2027-02-24") is that day wherever the browser is: read and written in UTC. On the browser's clock, its
// midnight is the day before, west of London.
export const dayFormat = (options: Intl.DateTimeFormatOptions) => {
  const utc = dateFormat({ ...options, timeZone: 'UTC' });
  return { format: (day: string) => utc.format(Date.parse(day)) };
};
// A moment, to the minute or its day only. DAY_SHORT_MONTH alone takes a day with no hour (dayFormat).
export const DATE_TIME = dateFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const DAY_MONTH = dateFormat({ day: 'numeric', month: 'long' });
export const DAY_SHORT_MONTH = dayFormat({ day: 'numeric', month: 'short' });
export const DAY_MONTH_YEAR = dateFormat({ day: 'numeric', month: 'long', year: 'numeric' });
// A figure not known, or not applying, wherever one is shown.
export const NO_VALUE = '—';

// A length of time in the largest unit that reads whole: "3 d", "5 h", "12 min".
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return t('{n} min', { n: formatCount(minutes) });
  const hours = minutes / 60;
  if (hours < 48) return t('{h} h', { h: formatCount(Math.round(hours)) });
  return t('{n} d', { n: formatCount(Math.round(hours / 24)) });
}
// A trade's side in a word: the trades and the exit lab write it alike.
// A position's or a trade's side, as traders say it; an order keeps its buy and sell.
export const SIDE_TAG = { LONG: '▲ Long', SHORT: '▼ Short' } as const;

// A result in the colour of its sign; zero, or none, in plain ink.
export const signClass = (value: number | null) => (!value ? 'text-ink' : value > 0 ? 'text-good-ink' : 'text-critical-ink');

