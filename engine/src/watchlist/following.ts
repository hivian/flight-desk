import type { Instrument } from '../../../shared/schemas.ts';
import type { BrokerGateway } from '../broker/gateway.ts';
import { t } from '../../../shared/i18n.ts';

// A stock in no list, with no position, order nor price alert waiting, stops being followed: its market data line is
// freed.
export function releaseIfUnused(gateway: BrokerGateway, kept: (symbol: string) => boolean, symbol: string): void {
  const { positions, orders } = gateway.account();
  const busy = positions.some((p) => p.symbol === symbol) || orders.some((o) => o.symbol === symbol);
  if (!busy && !kept(symbol) && gateway.instruments().some((i) => i.symbol === symbol)) gateway.unfollow(symbol);
}

// The desk names a stock by its ticker alone: two listings under one ticker would share orders and drawings.
export const listingConflict = (known: Instrument | undefined, exchange: string): string | null =>
  known && known.exchange !== exchange ? t("{symbol} est déjà suivie sur {exchange} : retire-la avant d'en suivre une autre cotation.", { symbol: known.symbol, exchange: known.exchange }) : null;
