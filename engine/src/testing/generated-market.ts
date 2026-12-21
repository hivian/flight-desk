import { roundToTick } from '../../../shared/risk.ts';
import type { Bar, Period } from '../../../shared/schemas.ts';
import { DAY_MS, MINUTE_MS, zonedParts, zonedTime } from '../../../shared/time.ts';

// The tests' market: generated prices, the only ones in the code, read by the tests' brokers (the IBKR double, the fake
// Alpaca). A symbol's bars are the same for the same moment whatever asks; a symbol it does not know trades as a US
// stock at a price of its own. Never real data, whose terms forbid passing it on.
const MINUTES_PER_DAY = 1440;
const DAYS_PER_WEEK = 7;
const MINUTES_PER_SESSION = 390;
const SESSIONS_PER_WEEK = 5;
const DAYS_PER_MONTH = 30;
const SESSIONS_PER_MONTH = 21;

const CALENDAR_MINUTES: Record<Period, number> = {
  '1m': 1,
  '2m': 2,
  '3m': 3,
  '5m': 5,
  '10m': 10,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '2h': 120,
  '3h': 180,
  '4h': 240,
  '1D': MINUTES_PER_DAY,
  '1W': MINUTES_PER_DAY * DAYS_PER_WEEK,
  '2W': MINUTES_PER_DAY * DAYS_PER_WEEK * 2,
  '1M': MINUTES_PER_DAY * DAYS_PER_MONTH,
  '3M': MINUTES_PER_DAY * DAYS_PER_MONTH * 3,
  '6M': MINUTES_PER_DAY * DAYS_PER_MONTH * 6,
  '1Y': MINUTES_PER_DAY * DAYS_PER_MONTH * 12,
};

const SESSIONS_PER_BAR: Partial<Record<Period, number>> = { '1D': 1, '1W': SESSIONS_PER_WEEK, '2W': SESSIONS_PER_WEEK * 2, '1M': SESSIONS_PER_MONTH, '3M': SESSIONS_PER_MONTH * 3, '6M': SESSIONS_PER_MONTH * 6, '1Y': SESSIONS_PER_MONTH * 12 };
const tradingMinutesPerBar = (period: Period) => {
  const sessions = SESSIONS_PER_BAR[period];
  return sessions === undefined ? CALENDAR_MINUTES[period] : MINUTES_PER_SESSION * sessions;
};

export const periodMs = (period: Period) => CALENDAR_MINUTES[period] * MINUTE_MS;

const GENERATION = {
  historyBars: 1500,
  pageBars: 500,
  seed: 7,
  startPrice: 100,
  driftEveryBars: 90,
  driftScale: 0.18,
  regimeVolatility: 0.09,
  regimeMin: 0.5,
  regimeMax: 2.2,
  gapScale: 0.08,
  wickScale: 0.45,
  volumeFloor: 0.35,
  tickVolumeFloor: 0.3,
};

// How a symbol trades here: its market's calendar, its last price, its daily volatility, its volume a minute and the
// tick its prices round to.
type Traded = { market: keyof typeof CALENDARS; price: number; dailyVol: number; minuteVolume: number; minTick: number };
const US = (price: number, dailyVol: number, minuteVolume: number): Traded => ({ market: 'US', price, dailyVol, minuteVolume, minTick: 0.01 });
const PARIS = (price: number, dailyVol: number, minuteVolume: number, minTick: number): Traded => ({ market: 'PARIS', price, dailyVol, minuteVolume, minTick });
const TRADED: Record<string, Traded> = {
  AAPL: US(187.4, 0.016, 140_000),
  NVDA: US(118.2, 0.032, 600_000),
  MSFT: US(415.8, 0.014, 50_000),
  TSLA: US(244.6, 0.035, 300_000),
  AMZN: US(184.9, 0.02, 120_000),
  META: US(521.3, 0.024, 40_000),
  GOOGL: US(172.6, 0.018, 60_000),
  SPY: US(602.4, 0.009, 200_000),
  QQQ: US(521.7, 0.011, 120_000),
  ASML: PARIS(642.2, 0.022, 2_500, 0.2),
  AIR: PARIS(152.36, 0.017, 4_000, 0.02),
  TTE: PARIS(58.12, 0.013, 12_000, 0.01),
  MC: PARIS(688.4, 0.018, 1_500, 0.1),
  SAN: PARIS(92.18, 0.012, 5_000, 0.02),
  BNP: PARIS(62.35, 0.017, 8_000, 0.01),
  'NQ1!': { market: 'CME', price: 21_480, dailyVol: 0.012, minuteVolume: 3_000, minTick: 0.25 },
  'ES1!': { market: 'CME', price: 6_020, dailyVol: 0.01, minuteVolume: 8_000, minTick: 0.25 },
  'SPX.IND': { market: 'INDEX', price: 6_010, dailyVol: 0.01, minuteVolume: 0, minTick: 0.01 },
  'BTC.USD': { market: 'CRYPTO', price: 95_000, dailyVol: 0.03, minuteVolume: 10, minTick: 0.25 },
};

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function hash(text: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16_777_619);
  return h >>> 0;
}

function gaussian(next: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

// When a symbol's market trades, in its exchange's zone and in minutes of the day: a stock's regular hours, a future's
// Globex day without its hour's pause, an index's regular session; on weekdays, but a cryptocurrency all week round. ponytail: no holidays, and a future's Sunday-evening open left out; add them if a chart needs them.
type Calendar = { zone: string; from: number; to: number; pause?: [number, number]; weekends?: boolean };
const CALENDARS = {
  // The regular session only: every unit's last bar ends on the stock's price, as the chart's regular hours show it.
  US: { zone: 'America/New_York', from: 9 * 60 + 30, to: 16 * 60 },
  PARIS: { zone: 'Europe/Paris', from: 9 * 60, to: 17 * 60 + 30 },
  CME: { zone: 'America/Chicago', from: 0, to: 24 * 60, pause: [16 * 60, 17 * 60] },
  INDEX: { zone: 'America/New_York', from: 9 * 60 + 30, to: 16 * 60 },
  CRYPTO: { zone: 'UTC', from: 0, to: 24 * 60, weekends: true },
} satisfies Record<string, Calendar>;
export const US_SYMBOLS = Object.keys(TRADED).filter((symbol) => TRADED[symbol]!.market === 'US');
// A symbol not listed: a US stock between 20 and 380.
const tradedOf = (symbol: string): Traded => TRADED[symbol] ?? US(Math.round((20 + (hash(symbol) / 4_294_967_296) * 360) * 100) / 100, 0.02, 30_000);
const SATURDAY = 6;
const MONTHS_PER_BAR: Partial<Record<Period, number>> = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 };
const WEEKS_PER_BAR: Partial<Record<Period, number>> = { '1W': 1, '2W': 2 };

// A date of the calendar (UTC midnight), `back` days before `from`'s, with its weekday (0 Sunday).
const dayBefore = (from: number, back: number) => {
  const date = new Date(from - back * DAY_MS);
  return { time: date.getTime(), year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: date.getUTCDay() };
};
const trades = (calendar: Calendar, weekday: number) => calendar.weekends === true || (weekday !== 0 && weekday !== SATURDAY);

// The open times of a symbol's last `count` bars up to `now`, oldest first, on its market's calendar: a daily bar at
// midnight UTC of its session's date (as IBKR stamps them), a week's on its Monday, a month's on its first session; an
// intraday bar on the clock (an hour's at 9:00, 10:00…), each one that overlaps the day's hours.
export function barTimes(symbol: string, period: Period, now: number, count: number): number[] {
  const calendar: Calendar = CALENDARS[tradedOf(symbol).market];
  const times: number[] = [];
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const months = MONTHS_PER_BAR[period];
  const weeks = WEEKS_PER_BAR[period];
  if (period === '1D') {
    for (let back = 0; times.length < count; back++) {
      const day = dayBefore(today, back);
      if (trades(calendar, day.weekday)) times.push(day.time);
    }
  } else if (weeks !== undefined) {
    const monday = dayBefore(today, (dayBefore(today, 0).weekday + 6) % 7).time;
    // Two weeks counted from 5 Jan. 1970, a Monday: the same fortnights whatever the day asked.
    const aligned = monday - (Math.round((monday - 4 * DAY_MS) / (7 * DAY_MS)) % weeks) * 7 * DAY_MS;
    for (let i = 0; i < count; i++) times.push(aligned - i * weeks * 7 * DAY_MS);
  } else if (months !== undefined) {
    const { year, month } = dayBefore(today, 0);
    const first = year * 12 + month - 1 - ((month - 1) % months);
    for (let index = first; times.length < count; index -= months) {
      let day = Date.UTC(Math.floor(index / 12), index % 12, 1);
      while (!trades(calendar, new Date(day).getUTCDay())) day += DAY_MS;
      if (day <= now) times.push(day);
    }
  } else {
    const step = CALENDAR_MINUTES[period];
    const local = zonedParts(now, calendar.zone);
    const localToday = Date.UTC(local.year, local.month - 1, local.day);
    for (let back = 0; times.length < count; back++) {
      const day = dayBefore(localToday, back);
      if (!trades(calendar, day.weekday)) continue;
      // No session crosses a change of hour (they happen on Sundays at night): the day's midnight and its minutes.
      const midnight = zonedTime(calendar.zone, day.year, day.month, day.day);
      for (let minute = Math.floor((calendar.to - 1) / step) * step; minute + step > calendar.from && times.length < count; minute -= step) {
        const [pauseFrom, pauseTo] = calendar.pause ?? [0, 0];
        if (minute < pauseTo && minute + step > pauseFrom) continue;
        const time = midnight + minute * MINUTE_MS;
        if (time <= now) times.push(time);
      }
    }
  }
  return times.reverse();
}

// A symbol's last bars of a period up to `now`, oldest first: a walk with drift, changes of regime, gaps and wicks,
// scaled to end on its price.
export function generatedBars(symbol: string, period: Period, now: number): Bar[] {
  const traded = tradedOf(symbol);
  const next = seededRandom(hash(symbol + period));
  const times = barTimes(symbol, period, now, GENERATION.historyBars);
  const sigma = traded.dailyVol * Math.sqrt(tradingMinutesPerBar(period) / MINUTES_PER_SESSION);
  const raw: Bar[] = [];
  let price = GENERATION.startPrice;
  let drift = 0;
  let regime = 1;
  for (let i = GENERATION.historyBars - 1; i >= 0; i--) {
    if (i % GENERATION.driftEveryBars === 0) drift = gaussian(next) * sigma * GENERATION.driftScale;
    regime = Math.min(
      GENERATION.regimeMax,
      Math.max(GENERATION.regimeMin, regime * Math.exp(gaussian(next) * GENERATION.regimeVolatility)),
    );
    const s = sigma * regime;
    const open = price * (1 + gaussian(next) * s * GENERATION.gapScale);
    const close = open * Math.exp(drift + gaussian(next) * s);
    raw.push({
      time: times[GENERATION.historyBars - 1 - i]!,
      open,
      close,
      high: Math.max(open, close) * (1 + Math.abs(gaussian(next)) * s * GENERATION.wickScale),
      low: Math.min(open, close) * (1 - Math.abs(gaussian(next)) * s * GENERATION.wickScale),
      volume: Math.round(
        traded.minuteVolume * tradingMinutesPerBar(period) * regime * (GENERATION.volumeFloor + next()),
      ),
    });
    price = close;
  }
  const scale = traded.price / price;
  const onTick = (value: number) => roundToTick(value * scale, traded.minTick);
  return raw.map((bar) => ({
    ...bar,
    open: onTick(bar.open),
    high: onTick(bar.high),
    low: onTick(bar.low),
    close: onTick(bar.close),
  }));
}

// A page of bars before `to`, as a broker hands them.
export const pageOf = (bars: Bar[], to: number | undefined) =>
  (to === undefined ? bars : bars.filter((bar) => bar.time < to)).slice(-GENERATION.pageBars).map((bar) => ({ ...bar }));

// A symbol's last price, the tick its prices round to, its volume a minute.
export const priceOf = (symbol: string) => tradedOf(symbol).price;
export const tickOf = (symbol: string) => tradedOf(symbol).minTick;
export const minuteVolumeOf = (symbol: string) => tradedOf(symbol).minuteVolume;

// The live prices the brokers stream: from a price, a small step for `ms` of trading, the volume traded meanwhile, and
// a noise for figures that wander with them; the same steps for the same seed.
export function quoteWalk(seed = GENERATION.seed) {
  const next = seededRandom(seed);
  return {
    step: (symbol: string, price: number, ms: number) => {
      const traded = tradedOf(symbol);
      return roundToTick(price * Math.exp(gaussian(next) * traded.dailyVol * Math.sqrt(ms / (MINUTES_PER_SESSION * MINUTE_MS))), traded.minTick);
    },
    volume: (symbol: string, ms: number) => Math.round(tradedOf(symbol).minuteVolume * (ms / MINUTE_MS) * (GENERATION.tickVolumeFloor + next())),
    noise: (scale: number) => Math.round(gaussian(next) * scale),
  };
}
