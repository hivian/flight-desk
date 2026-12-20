import { CLOSE_UNIT_COPY } from '../../../shared/copy.ts';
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

// A price alert reached, in the alerts' amber: its level, the quote or the close that reached it, and its note.
export function priceAlertNotice({ symbol, currency, price, closeUnit, triggeredPrice, note }: PriceAlert): FootNotice {
  const prices = { symbol, price: formatUnitPrice(price, currency), at: formatUnitPrice(triggeredPrice ?? price, currency) };
  const reached = closeUnit ? t('{symbol} : alerte {price} déclenchée, clôture {unit} à {at}.', { ...prices, unit: CLOSE_UNIT_COPY[closeUnit] }) : t('{symbol} : alerte {price} déclenchée à {at}.', prices);
  return { text: `${reached}${note ? ` ${note}` : ''}`, tone: 'warning' };
}
