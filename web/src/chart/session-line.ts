import type { ChartSession, Quote, QuoteSession } from '../../../shared/schemas.ts';
import type { Tokens } from '../tokens.ts';

export const SESSION_LINE_OVERLAY = 'sessionLine';
export type SessionLineData = { tag: string; priceText: string; tokens: Tokens };
// The last trade when it lies outside the bars shown: at night, before or after the regular session on a chart of it
// alone. Null when the bars carry it: those of all hours carry the night too since US stocks trade 23 hours (6 Dec.
// 2026, on SMART).
export function sessionLine(quote: Quote | null, shown: ChartSession): { price: number; session: QuoteSession } | null {
  if (!quote || quote.session === 'regular' || shown === 'extended') return null;
  return { price: quote.last, session: quote.session };
}
