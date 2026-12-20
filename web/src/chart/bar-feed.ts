import type { DataLoader, KLineData, Period as KPeriod } from 'klinecharts';
import { PERIODS, type Bar, type ChartSession, type Period } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { ApiError, getJson, listenBars } from '../api.ts';

export const K_PERIOD: Record<Period, KPeriod> = {
  '1m': { span: 1, type: 'minute' },
  '2m': { span: 2, type: 'minute' },
  '3m': { span: 3, type: 'minute' },
  '5m': { span: 5, type: 'minute' },
  '10m': { span: 10, type: 'minute' },
  '15m': { span: 15, type: 'minute' },
  '30m': { span: 30, type: 'minute' },
  '1h': { span: 1, type: 'hour' },
  '2h': { span: 2, type: 'hour' },
  '3h': { span: 3, type: 'hour' },
  '4h': { span: 4, type: 'hour' },
  '1D': { span: 1, type: 'day' },
  '1W': { span: 1, type: 'week' },
  '2W': { span: 2, type: 'week' },
  '1M': { span: 1, type: 'month' },
  '3M': { span: 3, type: 'month' },
  '6M': { span: 6, type: 'month' },
  '1Y': { span: 1, type: 'year' },
};

const NO_ANSWER = 'Impossible de charger les bougies : le moteur ne répond pas.';

const samePeriod = (a: KPeriod | null, b: KPeriod) => a?.type === b.type && a.span === b.span;
const periodOf = (period: KPeriod) => PERIODS.find((key) => samePeriod(K_PERIOD[key], period))!;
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
