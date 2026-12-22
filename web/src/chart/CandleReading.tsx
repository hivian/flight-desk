import { useEffect, useState, type RefObject } from 'react';
import type { Chart, KLineData, Point } from 'klinecharts';
import { snapToTick, type TickRule } from '../../../shared/risk.ts';
import { formatPrice } from '../format.ts';
import { t } from '../../../shared/i18n.ts';
import { CANDLE_PANE } from './theme.ts';

type Reading = { bar: KLineData; price: number | null };

// What a finger laid on the chart reads: the candle's prices, over the legend, and an alert at the height it was lifted
// from. Another touch elsewhere lets both go, the crosshair with them. `of`: the bars on screen; others, nothing read.
export function CandleReading({ chart, container, of, tickOf, canAlert, onAlert }: { chart: Chart | null; container: RefObject<HTMLElement | null>; of: string; tickOf: TickRule; canAlert: boolean; onAlert: (price: number) => void }) {
  const [reading, setReading] = useState<Reading | null>(null);
  useEffect(() => setReading(null), [of]);
  useEffect(() => {
    const touched = container.current;
    if (!chart || !touched) return;
    const read = (crosshair?: unknown) => {
      const { x, y, paneId } = (crosshair ?? {}) as { x?: number; y?: number; paneId?: string };
      const [point] = x === undefined || y === undefined ? [] : (chart.convertFromPixel([{ x, y }], { paneId: paneId ?? CANDLE_PANE }) as Partial<Point>[]);
      const bars = chart.getDataList();
      const bar = point?.dataIndex === undefined ? undefined : bars[Math.min(bars.length - 1, Math.max(0, point.dataIndex))];
      setReading(bar ? { bar, price: paneId === CANDLE_PANE && point?.value !== undefined && point.value > 0 ? point.value : null } : null);
    };
    // klinecharts says where its crosshair is, never that it has gone: each touch starts anew.
    const clear = () => setReading(null);
    chart.subscribeAction('onCrosshairChange', read);
    touched.addEventListener('pointerdown', clear, true);
    return () => {
      chart.unsubscribeAction('onCrosshairChange', read);
      touched.removeEventListener('pointerdown', clear, true);
    };
  }, [chart]);
  if (!reading) return null;
  const { bar, price } = reading;
  const alertAt = price === null ? null : snapToTick(price, tickOf);
  const figure = (label: string, value: number, tone = 'text-ink') => (
    <span className="flex gap-1.5">
      <span className="text-muted">{label}</span>
      <span className={`tabular-nums ${tone}`}>{formatPrice(value, tickOf)}</span>
    </span>
  );
  return (
    <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 border-b border-rule bg-panel px-3 py-1 text-2xs">
      <div role="status" aria-label={t('Bougie lue')} className="grid grid-cols-2 gap-x-4">
        {figure(t('Ouv.'), bar.open)}
        {figure(t('Haut'), bar.high)}
        {figure(t('Clôt.'), bar.close, bar.close >= bar.open ? 'text-good-ink' : 'text-critical-ink')}
        {figure(t('Bas'), bar.low)}
      </div>
      {canAlert && alertAt !== null && (
        <button
          type="button"
          onClick={() => {
            onAlert(alertAt);
            setReading(null);
          }}
          className="btn btn-secondary shrink-0 px-2.5 text-2xs"
        >
          {t('Alerte à {price}', { price: formatPrice(alertAt, tickOf) })}
        </button>
      )}
    </div>
  );
}
