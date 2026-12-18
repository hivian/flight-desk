import { useEffect, useState } from 'react';
import type { Chart as KChart } from 'klinecharts';
import type { TradeFill } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { formatPrice, formatQty } from '../../../shared/format.ts';
import type { TickRule } from '../../../shared/risk.ts';
import { getJson } from '../api.ts';
import type { Tokens } from '../tokens.ts';
import { FILL_MARK_OVERLAY, type FillMarkData } from './fill-mark-overlay.ts';
import { fillMarks, FILL_GROUP } from './fill-marks.ts';

const BELOW_PLAN = -1;

// The stock's orders on its chart, held or not, asked again whenever the position changes: a fill came. Kept while
// hidden, shown again at once.
export function useTradeFills(chart: KChart | null, tokens: Tokens | null, dataset: string | null, symbol: string, heldQty: number | null, tickOf: TickRule, shown: boolean) {
  const [fills, setFills] = useState<TradeFill[]>([]);
  useEffect(() => {
    let cancelled = false;
    getJson<TradeFill[]>(`${API.tradeFills}?symbol=${encodeURIComponent(symbol)}`).then(
      (loaded) => !cancelled && setFills(loaded),
      () => !cancelled && setFills([]),
    );
    return () => {
      cancelled = true;
    };
  }, [symbol, heldQty]);

  useEffect(() => {
    if (!chart || !tokens) return;
    const marks = shown ? fillMarks(fills, chart.getDataList()) : [];
    const ids = new Set(marks.map((m) => m.id));
    for (const overlay of chart.getOverlays({ groupId: FILL_GROUP })) if (!ids.has(overlay.id)) chart.removeOverlay({ id: overlay.id });
    for (const mark of marks) {
      const sign = mark.buy ? 1 : -1;
      const orders = mark.orders.map(({ qty, price }) => ({ price, text: `${formatQty(sign * qty, true)} @ ${formatPrice(price, tickOf)}` }));
      const data: FillMarkData = { buy: mark.buy, orders, tokens };
      const shape = { id: mark.id, points: [{ timestamp: mark.timestamp, value: mark.orders[0]!.price }], extendData: data };
      if (chart.getOverlays({ id: mark.id }).length > 0) chart.overrideOverlay(shape);
      else chart.createOverlay({ ...shape, groupId: FILL_GROUP, name: FILL_MARK_OVERLAY, lock: true, zLevel: BELOW_PLAN });
    }
  }, [chart, tokens, dataset, fills, tickOf, shown]);
}
