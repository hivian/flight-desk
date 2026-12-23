import type { DataLoader, KLineData, Period as KPeriod } from 'klinecharts';
import { partsOf, type PeriodUnit } from '../../../shared/periods.ts';
import { type Bar, type ChartSession, type Period } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { ApiError, getJson, listenBars } from '../api.ts';

const K_TYPES = { m: 'minute', h: 'hour', D: 'day', W: 'week', M: 'month', Y: 'year' } as const satisfies Record<PeriodUnit, KPeriod['type']>;
export const kPeriodOf = (period: Period): KPeriod => ({ span: partsOf(period).count, type: K_TYPES[partsOf(period).unit] });
const periodOf = ({ span, type }: KPeriod) => `${span}${(Object.keys(K_TYPES) as PeriodUnit[]).find((unit) => K_TYPES[unit] === type)!}` as Period;

const NO_ANSWER = 'Impossible de charger les bougies : le moteur ne répond pas.';

const samePeriod = (a: KPeriod | null, b: KPeriod) => a?.type === b.type && a.span === b.span;
export const toKLine = ({ time, ...bar }: Bar): KLineData => ({ timestamp: time, ...bar });
// The query of a stock's bars, or of the page of them before `to`, of the session asked.
export const barsQuery = (ticker: string, period: Period, to?: number, session: ChartSession = 'regular') =>
  `symbol=${encodeURIComponent(ticker)}&period=${period}${to === undefined ? '' : `&to=${to}`}${session === 'regular' ? '' : `&session=${session}`}`;

const datasetKey = (ticker: string, period: KPeriod) => `${ticker}|${periodOf(period)}`;

type FeedEvents = {
  current: () => { ticker: string | undefined; period: KPeriod | null };
  // The hours the chart shows, read at each request: a change of session reloads the chart.
  session: () => ChartSession;
  onLoaded: (dataset: string) => void;
  onLoadError: (message: string) => void;
  onLastPrice: (symbol: string, price: number) => void;
};

export function createBarFeed(events: FeedEvents): DataLoader {
  let unsubscribe: (() => void) | null = null;
  const isCurrent = (ticker: string, period: KPeriod) => {
    const current = events.current();
    return current.ticker === ticker && samePeriod(current.period, period);
  };

  return {
    getBars: async ({ type, timestamp, symbol, period, callback }) => {
      if (type === 'backward' || type === 'update' || (type === 'forward' && timestamp === null)) {
        callback([], false);
        return;
      }
      const key = datasetKey(symbol.ticker, period);
      try {
        const bars = await getJson<Bar[]>(`${API.bars}?${barsQuery(symbol.ticker, periodOf(period), type === 'forward' ? timestamp! : undefined, events.session())}`);
        if (!isCurrent(symbol.ticker, period)) return;
        callback(bars.map(toKLine), type === 'init' ? { forward: bars.length > 0, backward: false } : { forward: bars.length > 0 });
        if (type !== 'init') return;
        const last = bars.at(-1);
        if (last) events.onLastPrice(symbol.ticker, last.close);
        events.onLoaded(key);
      } catch (failure) {
        if (!isCurrent(symbol.ticker, period)) return;
        // An older page that fails ends the history there; the first one leaves the chart empty, the reason said on it.
        callback([], false);
        if (type === 'init') events.onLoadError(failure instanceof ApiError ? failure.message : NO_ANSWER);
      }
    },
    subscribeBar: ({ symbol, period, callback }) => {
      unsubscribe?.();
      unsubscribe = listenBars<Bar>(
        barsQuery(symbol.ticker, periodOf(period), undefined, events.session()),
        (bar) => {
          callback(toKLine(bar));
          events.onLastPrice(symbol.ticker, bar.close);
        },
        STREAM_EVENT.bar,
      );
    },
    unsubscribeBar: () => {
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}
