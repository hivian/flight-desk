import { useEffect } from 'react';
import type { Chart as KChart } from 'klinecharts';
import { SESSION_COPY } from '../../../shared/copy.ts';
import type { TickRule } from '../../../shared/risk.ts';
import type { ChartSession, Quote } from '../../../shared/schemas.ts';
import { formatPrice } from '../format.ts';
import type { Tokens } from '../tokens.ts';
import { SESSION_LINE_OVERLAY, sessionLine, type SessionLineData } from './session-line.ts';

const ID = 'session-line';
const BELOW_PLAN = -1;

// The last trade outside the bars shown, drawn as it comes: the pre-market price on a chart of the regular session.
export function useSessionLine(chart: KChart | null, tokens: Tokens | null, dataset: string | null, { quote, shown, tickOf }: { quote: Quote | null; shown: ChartSession; tickOf: TickRule }) {
  useEffect(() => {
    if (!chart || !tokens) return;
    const anchor = chart.getDataList().at(-1)?.timestamp;
    const line = sessionLine(quote, shown);
    const existing = chart.getOverlays({ id: ID }).length > 0;
    if (!line || anchor === undefined) {
      if (existing) chart.removeOverlay({ id: ID });
      return;
    }
    const overlay = { id: ID, points: [{ timestamp: anchor, value: line.price }], extendData: { tag: SESSION_COPY[line.session].tag, priceText: formatPrice(line.price, tickOf), tokens } satisfies SessionLineData };
    if (existing) chart.overrideOverlay(overlay);
    else chart.createOverlay({ ...overlay, name: SESSION_LINE_OVERLAY, lock: true, zLevel: BELOW_PLAN });
  }, [chart, tokens, dataset, quote, shown, tickOf]);
}
