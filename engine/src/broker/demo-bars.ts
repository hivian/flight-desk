import { roundToTick } from '../../../shared/risk.ts';
import type { Bar, Currency, Instrument, Period } from '../../../shared/schemas.ts';
import { DAY_MS, MINUTE_MS, zonedParts, zonedTime } from '../../../shared/time.ts';

// A simulated market: the fake broker's stocks and their bars.
const MINUTES_PER_DAY = 1440;
const DAYS_PER_WEEK = 7;
export const MINUTES_PER_SESSION = 390;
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
export const seriesKey = (symbol: string, period: Period) => `${symbol}|${period}`;

export const SIMULATION = {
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
  accountEveryTicks: 5,
  accountNoise: 12,
};

export type Fixture = Omit<Instrument, 'quotes' | 'tickBands' | 'isin' | 'currency'> & { currency: Currency; price: number; dailyVol: number; minuteVolume: number; isin?: string };

export const FIXTURES: Fixture[] = [
  { symbol: 'AAPL', name: 'Apple', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, price: 187.4, dailyVol: 0.016, minuteVolume: 140_000 },
  { symbol: 'NVDA', name: 'Nvidia', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, price: 118.2, dailyVol: 0.032, minuteVolume: 600_000 },
  { symbol: 'MSFT', name: 'Microsoft', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, price: 415.8, dailyVol: 0.014, minuteVolume: 50_000 },
  { symbol: 'ASML', name: 'ASML Holding', currency: 'EUR', exchange: 'Euronext', minTick: 0.2, price: 642.2, dailyVol: 0.022, minuteVolume: 2_500 },
  { symbol: 'AIR', name: 'Airbus', currency: 'EUR', exchange: 'Euronext', minTick: 0.02, price: 152.36, dailyVol: 0.017, minuteVolume: 4_000, isin: 'NL0000235190' },
  { symbol: 'TTE', name: 'TotalEnergies', currency: 'EUR', exchange: 'Euronext', minTick: 0.01, price: 58.12, dailyVol: 0.013, minuteVolume: 12_000 },
];

// Found by the search, followed once asked for.
const SEARCHABLE: Fixture[] = [
  { symbol: 'MC', name: 'LVMH', currency: 'EUR', exchange: 'Euronext', minTick: 0.1, price: 688.4, dailyVol: 0.018, minuteVolume: 1_500 },
  { symbol: 'SAN', name: 'Sanofi', currency: 'EUR', exchange: 'Euronext', minTick: 0.02, price: 92.18, dailyVol: 0.012, minuteVolume: 5_000 },
  { symbol: 'BNP', name: 'BNP Paribas', currency: 'EUR', exchange: 'Euronext', minTick: 0.01, price: 62.35, dailyVol: 0.017, minuteVolume: 8_000 },
  { symbol: 'TSLA', name: 'Tesla', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, price: 244.6, dailyVol: 0.035, minuteVolume: 300_000 },
  { symbol: 'AMZN', name: 'Amazon.com', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, price: 184.9, dailyVol: 0.02, minuteVolume: 120_000 },
  { symbol: 'META', name: 'Meta Platforms', currency: 'USD', exchange: 'NASDAQ', minTick: 0.01, price: 521.3, dailyVol: 0.024, minuteVolume: 40_000 },
  { symbol: 'NQ1!', name: 'Nasdaq 100, continu', currency: 'USD', exchange: 'CME', minTick: 0.25, price: 21_480, dailyVol: 0.012, minuteVolume: 3_000 },
  { symbol: 'ES1!', name: 'S&P 500, continu', currency: 'USD', exchange: 'CME', minTick: 0.25, price: 6_020, dailyVol: 0.01, minuteVolume: 8_000 },
  { symbol: 'SPX.IND', name: 'S&P 500 Stock Index (indice)', currency: 'USD', exchange: 'CBOE', minTick: 0.01, price: 6_010, dailyVol: 0.01, minuteVolume: 0 },
  { symbol: 'BTC.USD', name: 'Bitcoin', currency: 'USD', exchange: 'ZEROHASH', minTick: 0.25, price: 95_000, dailyVol: 0.03, minuteVolume: 10 },
];
export const UNIVERSE = [...FIXTURES, ...SEARCHABLE];

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function hash(text: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16_777_619);
  return h >>> 0;
}

export function gaussian(next: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

// When a fixture's market trades, in its exchange's zone and in minutes of the day: a stock's regular and extended
// hours, a future's Globex day without its hour's pause, an index's regular session; on weekdays, but a cryptocurrency
// all week round. ponytail: no holidays, and a future's Sunday-evening open left out; add them if a chart needs them.
type Calendar = { zone: string; from: number; to: number; pause?: [number, number]; weekends?: boolean };
const US_STOCKS: Calendar = { zone: 'America/New_York', from: 4 * 60, to: 20 * 60 };
const CALENDARS: Record<string, Calendar> = {
  NASDAQ: US_STOCKS,
  Euronext: { zone: 'Europe/Paris', from: 9 * 60, to: 17 * 60 + 30 },
  CME: { zone: 'America/Chicago', from: 0, to: 24 * 60, pause: [16 * 60, 17 * 60] },
  CBOE: { zone: 'America/New_York', from: 9 * 60 + 30, to: 16 * 60 },
  ZEROHASH: { zone: 'UTC', from: 0, to: 24 * 60, weekends: true },
};
const calendarOf = (fixture: Fixture) => CALENDARS[fixture.exchange] ?? US_STOCKS;
const SATURDAY = 6;
const MONTHS_PER_BAR: Partial<Record<Period, number>> = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 };
const WEEKS_PER_BAR: Partial<Record<Period, number>> = { '1W': 1, '2W': 2 };

// A date of the calendar (UTC midnight), `back` days before `from`'s, with its weekday (0 Sunday).
const dayBefore = (from: number, back: number) => {
  const date = new Date(from - back * DAY_MS);
  return { time: date.getTime(), year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: date.getUTCDay() };
};
const trades = (calendar: Calendar, weekday: number) => calendar.weekends === true || (weekday !== 0 && weekday !== SATURDAY);

// The open times of a fixture's last `count` bars up to `now`, oldest first, on its market's calendar: a daily bar at
// midnight UTC of its session's date (as IBKR stamps them), a week's on its Monday, a month's on its first session; an
// intraday bar within the day's hours, from their start.
export function barTimes(fixture: Fixture, period: Period, now: number, count: number): number[] {
  const calendar = calendarOf(fixture);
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
      for (let minute = calendar.to - ((calendar.to - calendar.from) % step || step); minute >= calendar.from && times.length < count; minute -= step) {
        const [pauseFrom, pauseTo] = calendar.pause ?? [0, 0];
        if (minute < pauseTo && minute + step > pauseFrom) continue;
        const time = midnight + minute * MINUTE_MS;
        if (time <= now) times.push(time);
      }
    }
  }
  return times.reverse();
}

export function history(fixture: Fixture, period: Period, now: number): Bar[] {
  const next = seededRandom(hash(fixture.symbol + period));
  const times = barTimes(fixture, period, now, SIMULATION.historyBars);
  const sigma = fixture.dailyVol * Math.sqrt(tradingMinutesPerBar(period) / MINUTES_PER_SESSION);
  const raw: Bar[] = [];
  let price = SIMULATION.startPrice;
  let drift = 0;
  let regime = 1;
  for (let i = SIMULATION.historyBars - 1; i >= 0; i--) {
    if (i % SIMULATION.driftEveryBars === 0) drift = gaussian(next) * sigma * SIMULATION.driftScale;
    regime = Math.min(
      SIMULATION.regimeMax,
      Math.max(SIMULATION.regimeMin, regime * Math.exp(gaussian(next) * SIMULATION.regimeVolatility)),
    );
    const s = sigma * regime;
    const open = price * (1 + gaussian(next) * s * SIMULATION.gapScale);
    const close = open * Math.exp(drift + gaussian(next) * s);
    raw.push({
      time: times[SIMULATION.historyBars - 1 - i]!,
      open,
      close,
      high: Math.max(open, close) * (1 + Math.abs(gaussian(next)) * s * SIMULATION.wickScale),
      low: Math.min(open, close) * (1 - Math.abs(gaussian(next)) * s * SIMULATION.wickScale),
      volume: Math.round(
        fixture.minuteVolume * tradingMinutesPerBar(period) * regime * (SIMULATION.volumeFloor + next()),
      ),
    });
    price = close;
  }
  const scale = fixture.price / price;
  const onTick = (value: number) => roundToTick(value * scale, fixture.minTick);
  return raw.map((bar) => ({
    ...bar,
    open: onTick(bar.open),
    high: onTick(bar.high),
    low: onTick(bar.low),
    close: onTick(bar.close),
  }));
}

export const pageOf = (bars: Bar[], to: number | undefined) =>
  (to === undefined ? bars : bars.filter((bar) => bar.time < to)).slice(-SIMULATION.pageBars).map((bar) => ({ ...bar }));
