import { locale } from './i18n.ts';
import { tickDecimals, type TickRule } from './risk.ts';
import type { ListingCurrency } from './schemas.ts';

// Numbers in the desk's language (1 234,56 in French, 1,234.56 in English), as the desk writes them on the page, in
// its alerts and in its refusals.
const formatters = new Map<string, Intl.NumberFormat>();

function format(value: number, options: Intl.NumberFormatOptions): string {
  const key = `${locale()}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale(), options);
    formatters.set(key, formatter);
  }
  return formatter.format(value);
}

const sign = (signed: boolean): Intl.NumberFormatOptions['signDisplay'] => (signed ? 'exceptZero' : 'auto');

export const formatFixed = (value: number, decimals: number) =>
  format(value, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

// An amount in pence is said in pounds; a price in pence stays in pence (72,50 GBX), as London quotes it.
const PENCE = 100;
export const formatMoney = (value: number, currency: ListingCurrency, signed = false): string =>
  currency === 'GBX'
    ? formatMoney(value / PENCE, 'GBP', signed)
    : format(value, { style: 'currency', currency, maximumFractionDigits: 0, signDisplay: sign(signed) });

// The sign as the language writes it: after a space in French (71 %), against the figure in English (71%).
export const formatPct = (value: number, digits = 1, signed = false) =>
  `${format(value, { maximumFractionDigits: digits, signDisplay: sign(signed) })}${locale().startsWith('fr') ? ' ' : ''}%`;

export const formatR = (value: number, signed = false) =>
  `${format(value, { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: sign(signed) })} R`;

// Shares whole, a cryptocurrency's coins in fractions (1e-8 at most).
export const formatQty = (value: number, signed = false) => format(value, { maximumFractionDigits: Number.isInteger(value) ? 0 : 8, signDisplay: sign(signed) });
export const formatCount = (value: number, signed = false) =>
  format(value, { maximumFractionDigits: 0, signDisplay: sign(signed) });

export const formatPrice = (price: number, tickOf: TickRule) => formatFixed(price, tickDecimals(tickOf(price)));

// A ratio as the Fibonacci tools write it (0,618, 1,272), up to three decimals, as typed in their settings too.
export const formatRatio = (value: number) => format(value, { maximumFractionDigits: 3, useGrouping: false });

// A quote as IBKR gives it, up to four decimals.
// A price in a sentence: two decimals as the axis and the ticket show it; the tick's finer grid is theirs.
export const formatQuote = (value: number) => format(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// A price to the cent in its currency (152,40 €, 160,48 $, 2 345 ¥ without cents): the money formats above round to
// the unit. Any listing's currency (SGD for a stock charted only): Intl knows them all.
export const formatUnitPrice = (value: number, currency: ListingCurrency) => format(value, { style: 'currency', currency, maximumFractionDigits: 2 });
