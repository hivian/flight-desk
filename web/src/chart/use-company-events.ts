import { useEffect } from 'react';
import type { Chart as KChart } from 'klinecharts';
import type { Company } from '../../../shared/schemas.ts';
import { formatQuote } from '../../../shared/format.ts';
import type { Tokens } from '../tokens.ts';
import { EVENT_MARK_OVERLAY, type EventMarkData } from './event-mark-overlay.ts';

const GROUP = 'company-events';
const BELOW_PLAN = -1;
// A date's mark sits on the bar of its day, at the open.
const dayStart = (date: string) => Date.parse(`${date}T00:00:00Z`);

// The company's past events within the bars loaded, marked at their day: ex-dividends as D with the amount, splits
// as S with the ratio. Past reports are not: only the next one counts, said in the bar with its details.
export function useCompanyEvents(chart: KChart | null, tokens: Tokens | null, dataset: string | null, company: Company | null) {
  useEffect(() => {
    if (!chart || !tokens) return;
    const bars = chart.getDataList();
    const first = bars[0]?.timestamp;
    const last = bars.at(-1)?.timestamp;
    const marks: { id: string; timestamp: number; data: EventMarkData }[] = [];
    if (company && first !== undefined && last !== undefined) {
      const within = (date: string) => {
        const at = dayStart(date);
        return at >= first && at <= last ? at : null;
      };
      for (const dividend of company.dividends) {
        const at = within(dividend.exDate);
        if (at !== null) marks.push({ id: `${GROUP}:d:${dividend.exDate}`, timestamp: at, data: { text: `D ${formatQuote(dividend.amount)}`, tone: 'muted', tokens } });
      }
      for (const split of company.splits) {
        const at = within(split.date);
        if (at !== null) marks.push({ id: `${GROUP}:s:${split.date}`, timestamp: at, data: { text: `S ${split.ratio}`, tone: 'muted', tokens } });
      }
    }
    const ids = new Set(marks.map((m) => m.id));
    for (const overlay of chart.getOverlays({ groupId: GROUP })) if (!ids.has(overlay.id)) chart.removeOverlay({ id: overlay.id });
    for (const mark of marks) {
      const shape = { id: mark.id, points: [{ timestamp: mark.timestamp, value: 0 }], extendData: mark.data };
      if (chart.getOverlays({ id: mark.id }).length > 0) chart.overrideOverlay(shape);
      else chart.createOverlay({ ...shape, groupId: GROUP, name: EVENT_MARK_OVERLAY, lock: true, zLevel: BELOW_PLAN });
    }
  }, [chart, tokens, dataset, company]);
}
