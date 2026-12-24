import type { Behaviour, Cut } from '../../../shared/behaviour.ts';
import { fxRate } from '../../../shared/risk.ts';
import type { Account, ObservationReport, TradeSummary } from '../../../shared/schemas.ts';
import type { JournalPosition } from '../trades/journal-reader.ts';

// The account as Hermes reads it in discreet mode, by the trader's choice (Settings): proportions of the account,
// never an amount nor a quantity. A position is its weight and its result in percent, a trade its result in percent of
// its entry and in R, the account's figures percents of its value. The prices stay: they are the market's. What the
// model receives follows, so that no figure of the account leaves the desk.
export const DISCREET_NOTE =
  "Discreet mode, by the trader's choice: amounts are proportions of the account (percent of its value, nav = 100), quantities are left out, the prices are the market's. Never ask for, guess or compute an amount.";

const round = (value: number) => Math.round(value * 100) / 100;
// A share in percent; null when either side is unknown.
const pct = (value: number | null | undefined, of: number): number | null =>
  value !== null && value !== undefined && Number.isFinite(value) && Number.isFinite(of) && of !== 0 ? round((value / of) * 100) : null;

// An amount in a message, as the desk writes them ($1,234, HK$12, £1,234, CHF 1,234) or as its older French
// records do (1 234 €, -5 700 $US, 1 234 SEK), and a count of shares: taken out of what Hermes reads.
// A number with its thousands' spaces: a space or a separator counts only when a digit follows it.
const NUMBER = '\\d(?:\\d|[.,\\s\\u00a0\\u202f](?=\\d))*';
// A currency's symbol as Intl writes it ($, HK$, US$, CA$, A$, $US, $CA, £, £GB, €, ¥); a code
// otherwise (CHF, SEK, JPY, any base IBKR keeps an account in).
const SYMBOL = '(?:[A-Z]{1,2}\\$|\\$(?:[A-Z]{2})?|£(?:GB)?|€|¥)';
const AMOUNT = new RegExp(`[-+−]?(?:${SYMBOL}\\s?|\\b[A-Z]{3}\\s)${NUMBER}|[-+−]?${NUMBER}\\s?(?:${SYMBOL}|[A-Z]{3})(?![A-Za-z])`, 'g');
const SHARES = new RegExp(`${NUMBER}\\s?(actions?|titres?|shares?|parts?)\\b`, 'gi');
export const maskAmounts = (text: string) => text.replace(AMOUNT, '[amount]').replace(SHARES, '[quantity] $1');

// An analysis speaks of the market, whose prices stay: what it may say of the account goes, a result (an amount with its
// sign, which a price never has) and a count of shares.
// The currencies by name, IBKR's offshore yuan with them: "−2 ATR" is a distance on the chart, and the hyphen of BTC-USD no sign.
const MONEY = `(?:${SYMBOL}|${Intl.supportedValuesOf('currency').join('|')}|CNH)`;
const RESULT = new RegExp(`(?<![A-Za-z\\d])[-+−](?:${MONEY}\\s?${NUMBER}|${NUMBER}\\s?${MONEY}(?![A-Za-z]))`, 'g');
export const maskHoldings = (text: string) => text.replace(RESULT, '[amount]').replace(SHARES, '[quantity] $1');

export function discreetAccount(account: Account) {
  const { nav, grossPositionValue, dayPnl, dayRealized, balances, cashByCurrency, positions, orders, notices, ...rest } = account;
  return {
    ...rest,
    discreet: true,
    exposurePct: pct(grossPositionValue, nav),
    dayPnlPct: pct(dayPnl, nav),
    ...(dayRealized === undefined ? {} : { dayRealizedPct: pct(dayRealized, nav) }),
    ...(balances ? { balancesPct: Object.fromEntries(Object.entries(balances).map(([key, value]) => [key, pct(value, nav)])) } : {}),
    ...(cashByCurrency ? { cashByCurrencyPct: cashByCurrency.map(({ currency, base }) => ({ currency, pct: pct(base, nav) })) } : {}),
    positions: positions.map(({ qty, avgCost, marketPrice, currency, ...position }) => ({
      ...position,
      currency,
      side: qty < 0 ? 'SHORT' : 'LONG',
      avgCost,
      marketPrice,
      weightPct: pct(Math.abs(qty) * marketPrice * fxRate(account.fxToBase, currency), nav),
      pnlPct: Number.isFinite(avgCost) && avgCost !== 0 && Number.isFinite(marketPrice) ? round((Math.sign(qty || 1) * (marketPrice - avgCost) * 100) / avgCost) : null,
    })),
    orders: orders.map(({ qty, ...order }) => order),
    ...(notices ? { notices: notices.map((notice) => ({ ...notice, message: maskAmounts(notice.message) })) } : {}),
  };
}

// A trade's result in percent of what its entry weighed, and in R as before; no quantity, no commissions.
export function discreetTrade(trade: TradeSummary, fxToBase: Account['fxToBase']) {
  const { qty, pnl, commissions, ...rest } = trade;
  const entryWeight = trade.entryPrice === null ? Number.NaN : Math.abs(qty) * trade.entryPrice * fxRate(fxToBase, trade.currency);
  return { ...rest, pnlPct: pct(pnl, entryWeight) };
}

export function discreetPosition({ qty, ...position }: JournalPosition) {
  return position;
}

export function discreetBehaviour(behaviour: Behaviour, nav: number) {
  const cut = ({ pnl, ...each }: Cut) => ({ ...each, pnlPct: pct(pnl, nav) });
  const { tails } = behaviour;
  return {
    holds: behaviour.holds.map(cut),
    hours: behaviour.hours.map(cut),
    days: { ...behaviour.days, busy: cut(behaviour.days.busy), quiet: cut(behaviour.days.quiet) },
    reentry: cut(behaviour.reentry),
    tails: { count: tails.count, winsPct: pct(tails.wins, nav), lossesPct: pct(tails.losses, nav), withoutPct: pct(tails.without, nav) },
  };
}

export function discreetReport<T extends Pick<ObservationReport, 'trades'>>(report: T, nav: number) {
  const { pnl, ...trades } = report.trades;
  return { ...report, trades: { ...trades, pnlPct: pct(pnl, nav) } };
}
