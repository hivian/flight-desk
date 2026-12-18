import { formatCount, formatUnitPrice } from '../../../shared/format.ts';
import type { FillEvent, PriceAlert } from '../../../shared/schemas.ts';
import { t } from '../../../shared/i18n.ts';

export type FootNotice = { text: string; tone: 'good' | 'critical' | 'warning' };

// A fill in a line at the foot of the screen: what it did when known, the side alone otherwise; a stop hit in red.
export function fillNotice(fill: FillEvent): FootNotice {
  const what =
    fill.role === 'entry' ? t('entrée exécutée') : fill.role === 'stop' ? t('stop exécuté') : fill.role === 'target' ? t('objectif atteint') : fill.action === 'BUY' ? t('achat exécuté') : t('vente exécutée');
  return { text: t('{symbol} : {what}, {qty} actions à {price}.', { symbol: fill.symbol, what, qty: formatCount(fill.qty), price: formatUnitPrice(fill.price, fill.currency) }), tone: fill.role === 'stop' ? 'critical' : 'good' };
}

// A price alert reached, in the alerts' amber: its level, the quote that reached it, and its note.
export const priceAlertNotice = ({ symbol, currency, price, triggeredPrice, note }: PriceAlert): FootNotice => ({
  text: `${t('{symbol} : alerte {price} déclenchée à {at}.', { symbol, price: formatUnitPrice(price, currency), at: formatUnitPrice(triggeredPrice ?? price, currency) })}${note ? ` ${note}` : ''}`,
  tone: 'warning',
});
