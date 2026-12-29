import type { DataLoader, KLineData, Period as KPeriod } from 'klinecharts';
import { partsOf, type PeriodUnit } from '../../../shared/periods.ts';
import { type Bar, type ChartSession, type Period } from '../../../shared/schemas.ts';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { ApiError, getJson, listenBars } from '../api.ts';

const K_TYPES = { m: 'minute', h: 'hour', D: 'day', W: 'week', M: 'month', Y: 'year' } as const satisfies Record<PeriodUnit, KPeriod['type']>;
export const kPeriodOf = (period: Period): KPeriod => ({ span: partsOf(period).count, type: K_TYPES[partsOf(period).unit] });
const periodOf = ({ span, type }: KPeriod) => `${span}${(Object.keys(K_TYPES) as PeriodUnit[]).find((unit) => K_TYPES[unit] === type)!}` as Period;

const NO_ANSWER = 'The candles could not load: the engine is not answering.';
// Longer than the engine waits for IBKR (30 s): past it, the answer was lost on the way.
const ANSWER_MS = 45_000;
// The wait after an older page failed, twice as long at each failure in a row: the chart asks again at every pixel
// scrolled and every live bar, and IBKR paces its history (about 60 requests in ten minutes).
const RETRY_MS = { min: 2_000, max: 15_000 };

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
  // The chart's loads from the start (a symbol, a unit, a session, a retry), and the pages failed in a row since.
  let loads = 0;
  let failures = 0;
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
      if (type === 'init') {
        loads += 1;
        failures = 0;
      }
      const load = loads;
      const left = () => load !== loads || !isCurrent(symbol.ticker, period);
      try {
        const query = barsQuery(symbol.ticker, periodOf(period), type === 'forward' ? timestamp! : undefined, events.session());
        const bars = await getJson<Bar[]>(`${API.bars}?${query}`, AbortSignal.timeout(ANSWER_MS));
        if (left()) return;
        failures = 0;
        callback(bars.map(toKLine), type === 'init' ? { forward: bars.length > 0, backward: false } : { forward: bars.length > 0 });
        if (type !== 'init') return;
        const last = bars.at(-1);
        if (last) events.onLastPrice(symbol.ticker, last.close);
        events.onLoaded(key);
      } catch (failure) {
        if (left()) return;
        // The first page leaves the chart empty, the reason said on it. An older one that fails is not the start of the
        // history, an empty answer alone is: the chart, told there may be more, asks for it again at its next move.
        if (type === 'init') {
          callback([], false);
          events.onLoadError(failure instanceof ApiError ? failure.message : NO_ANSWER);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(RETRY_MS.min * 2 ** failures++, RETRY_MS.max)));
        if (!left()) callback([], true);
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
