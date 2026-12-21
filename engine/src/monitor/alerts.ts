import { formatMoney, formatPct, formatQuote } from '../../../shared/format.ts';
import { locale, msg, t } from '../../../shared/i18n.ts';
import type { Account, Limits, ListingCurrency } from '../../../shared/schemas.ts';
import { surprisePct } from '../../../shared/earnings.ts';
import { daysUntil, deskTimeZone } from '../../../shared/time.ts';
import type { CompanyEvents } from '../fundamentals/company.ts';

export type Alert = { key: string; message: string };

export type Snapshot = {
  account: Account;
  limits: Limits;
  // Local calendar day, part of the keys of alerts that hold for one day.
  day: string;
  // The same day as YYYY-MM-DD, for the dates of the companies' events.
  today?: string;
  // The next report and ex-dividend of each stock held, when known.
  events?: Record<string, CompanyEvents>;
};

// A report this close, or an ex-dividend tomorrow, on a stock held: said once a day until it is past. A report
// published, its outcome against the estimate, the day it comes and the one after.
const EARNINGS_WARN_DAYS = 2;
const REPORTED_WITHIN_DAYS = 1;
const WHEN = [msg('aujourd’hui'), msg('demain'), msg('dans 2 jours')];
const surprise = (value: number) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 1, signDisplay: 'always' }).format(value);

const pct = (value: number, signed = false) => formatPct(value, 1, signed);
const money = (value: number, currency: ListingCurrency) => formatMoney(value, currency, true);
const price = formatQuote;
// Discord shows the first line in bold, as Hermes' verdicts do: what happened, then the detail.
export const titled = (title: string, ...lines: string[]) => [`**${title}**`, ...lines].join('\n');
// A time of day in the desk's zone, as the messages give it: 00 to 23 in either language, as the page does.
export const clock = (at: number) =>
  new Intl.DateTimeFormat(locale(), { timeZone: deskTimeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

// What deserves the trader's attention now. While the broker is out of reach every figure is stale: nothing is
// reported, the lost link itself neither (the page shows it; its message removed 9 Dec. 2026).
export function activeAlerts({ account, limits, day, today, events = {} }: Snapshot): Alert[] {
  if (!account.connected) return [];
  const alerts: Alert[] = [];
  const cushion = account.marginCushion * 100;
  if (cushion < limits.MARGIN_CUSHION_PCT) {
    alerts.push({ key: 'margin-low', message: titled(t('Réserve de marge basse'), t('{cushion}, sous ton minimum de {min}.', { cushion: pct(cushion), min: pct(limits.MARGIN_CUSHION_PCT) })) });
  }
  const dayLoss = (-account.dayPnl / account.nav) * 100;
  if (dayLoss >= limits.DAY_LOSS_PCT) {
    alerts.push({
      key: `day-loss:${day}`,
      message: titled(
        t('Perte du jour atteinte'),
        t('{loss} du capital ({money}), ta limite est {limit}.', { loss: pct(dayLoss), money: money(account.dayPnl, account.baseCurrency), limit: pct(limits.DAY_LOSS_PCT) }),
      ),
    });
  }
  if (today) {
    for (const position of account.positions) {
      const known = events[position.symbol];
      if (!known) continue;
      const report = known.nextEarnings === null ? null : daysUntil(known.nextEarnings, today);
      if (report !== null && report >= 0 && report <= EARNINGS_WARN_DAYS) {
        alerts.push({
          key: `earnings:${position.symbol}:${known.nextEarnings}`,
          message: titled(t('{symbol} : résultats {when}', { symbol: position.symbol, when: t(WHEN[report]!) }), t("{shares} en position : le cours peut sauter à l'ouverture, au-delà du stop.", { shares: t('{count} action', { count: Math.abs(position.qty) }) })),
        });
      }
      const reported = known.lastReport;
      if (reported?.epsActual !== null && reported !== null && daysUntil(today, reported.date) <= REPORTED_WITHIN_DAYS) {
        const pct = surprisePct(reported);
        const against = pct === null ? '' : t(' contre {estimate} attendu ({surprise} %)', { estimate: price(reported.epsEstimate!), surprise: surprise(pct) });
        alerts.push({
          key: `reported:${position.symbol}:${reported.date}`,
          message: titled(t('{symbol} : résultats publiés', { symbol: position.symbol }), t('BPA {eps}{against}, {shares} en position.', { eps: price(reported.epsActual), against, shares: t('{count} action', { count: Math.abs(position.qty) }) })),
        });
      }
      const exDividend = known.nextExDividend && daysUntil(known.nextExDividend.date, today) === 1 ? known.nextExDividend : null;
      if (exDividend && position.qty > 0) {
        alerts.push({
          key: `ex-dividend:${position.symbol}:${exDividend.date}`,
          message: titled(t('{symbol} : détachement de dividende demain', { symbol: position.symbol }), t("{amount} par action retiré du cours à l'ouverture : un stop serré peut être touché.", { amount: price(exDividend.amount) })),
        });
      }
    }
  }
  return alerts;
}
