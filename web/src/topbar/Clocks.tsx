import { Fragment, useEffect, useState } from 'react';
import { zonedParts } from '../../../shared/time.ts';
import { BROWSER_TIME_ZONE, dateFormat, type DateFormat } from '../format.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

const TICK_MS = 1_000;
// On 24 hours whatever the browser's language: a trader's clock.
const clockIn = (timeZone: string) => dateFormat({ timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// A zone named by its city, as the trader knows it: « Europe/Paris » is Paris.
const cityOf = (timeZone: string) => timeZone.split('/').at(-1)!.replaceAll('_', ' ');
const at = (hour: number, minute = 0) => hour * 60 + minute;

export type MarketState = 'regular' | 'extended' | 'closed';
// A session ending before it starts (`to` < `from`) runs over midnight: its evening opens the next weekday's trading.
type Session = { name: string; from: number; to: number; state: Exclude<MarketState, 'closed'> };
export type Market = { label: string; name: string; exchange: string; zone: string; sessions: Session[] };

// Each exchange's day in its own minutes: its regular sessions, and around them the hours it still trades (US, 23 hours
// since 6 Dec. 2026, from Sunday 21:00 to Friday 20:00) or holds its auctions.
// ponytail: no holiday calendar; the lamp is a hint, the quotes say what trades.
export const MARKETS: Market[] = translated([
  {
    label: 'NY',
    name: 'New York',
    exchange: msg('Wall Street'),
    zone: 'America/New_York',
    sessions: [
      { name: msg('nuit'), from: at(21), to: at(4), state: 'extended' },
      { name: msg('pré-marché'), from: at(4), to: at(9, 30), state: 'extended' },
      { name: msg('séance'), from: at(9, 30), to: at(16), state: 'regular' },
      { name: msg('après-bourse'), from: at(16), to: at(20), state: 'extended' },
    ],
  },
  {
    label: 'Paris',
    name: 'Paris',
    exchange: msg('Euronext et Xetra'),
    zone: 'Europe/Paris',
    sessions: [
      { name: msg('séance'), from: at(9), to: at(17, 30), state: 'regular' },
      { name: msg('enchère de clôture'), from: at(17, 30), to: at(17, 35), state: 'extended' },
    ],
  },
  {
    label: 'HK',
    name: 'Hong Kong',
    exchange: msg('Bourse de Hong Kong'),
    zone: 'Asia/Hong_Kong',
    sessions: [
      { name: msg('pré-ouverture'), from: at(9), to: at(9, 30), state: 'extended' },
      { name: msg('matin'), from: at(9, 30), to: at(12), state: 'regular' },
      { name: msg('après-midi'), from: at(13), to: at(16), state: 'regular' },
      { name: msg('enchère de clôture'), from: at(16), to: at(16, 10), state: 'extended' },
    ],
  },
]);

// The session an exchange is in now, by its own clock; none on a weekend or outside them. Weekdays from Monday, 0.
export function sessionNow(market: Market, now: number): Session | null {
  const { weekday, hour, minute } = zonedParts(now, market.zone);
  const minutes = at(hour, minute);
  const weekdayOf = (s: Session) => (s.to < s.from && minutes >= s.from ? (weekday + 1) % 7 : weekday);
  return market.sessions.find((s) => weekdayOf(s) < 5 && (s.to < s.from ? minutes >= s.from || minutes < s.to : minutes >= s.from && minutes < s.to)) ?? null;
}

const LOCAL = clockIn(BROWSER_TIME_ZONE);
const pad = (n: number) => String(n).padStart(2, '0');
// Minutes of an exchange's day on its own clock: 09:30.
const wall = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

const LAMP: Record<MarketState, string> = { regular: 'bg-good-ink', extended: 'bg-warning', closed: 'bg-rule-strong' };
type Clock = { label: string; name: string; zone: string; market: Market | null; format: DateFormat };
const CLOCKS: Clock[] = [
  ...MARKETS.map((market) => ({ label: market.label, name: market.name, zone: market.zone, market, format: clockIn(market.zone) })),
  // The trader's own time, when no exchange shows it already.
  ...(MARKETS.some((m) => m.zone === BROWSER_TIME_ZONE)
    ? []
    : [{ label: cityOf(BROWSER_TIME_ZONE), name: cityOf(BROWSER_TIME_ZONE), zone: BROWSER_TIME_ZONE, market: null, format: LOCAL }]),
];

// The exchanges' times side by side in the bar's own grammar (a small label over a bold figure, as the account's), a
// lamp by each for its session; pointed at, its sessions.
export function Clocks() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(tick);
  }, []);
  return (
    <div className="flex items-center gap-3">
      {CLOCKS.map(({ label, name, zone, market, format }) => (
        <div key={zone} tabIndex={market ? 0 : undefined} aria-describedby={market ? `hours-${label}` : undefined} className="group relative rounded-control outline-none focus-visible:ring-2 focus-visible:ring-set">
          <div role="timer" aria-label={t('Heure {city}', { city: name })} className="grid leading-tight">
            <span className="flex items-center gap-1.5 text-2xs text-muted">
              {label}
              {market && <i aria-hidden="true" className={`inline-block size-1.5 rounded-full ${LAMP[sessionNow(market, now)?.state ?? 'closed']}`} />}
            </span>
            <span className="font-bold tabular-nums text-ink">{format.format(now)}</span>
          </div>
          {market && <Hours id={`hours-${label}`} market={market} now={now} />}
        </div>
      ))}
    </div>
  );
}

// Shown at once while the clock is pointed at or focused: the exchange and its sessions on its own clock, the one it is
// in now in bold.
function Hours({ id, market, now }: { id: string; market: Market; now: number }) {
  const current = sessionNow(market, now)?.name ?? null;
  return (
    <div
      id={id}
      role="tooltip"
      className="pointer-events-none invisible absolute top-full left-1/2 z-40 mt-2 w-max -translate-x-1/2 rounded-window border border-rule bg-panel p-3 text-2xs text-ink opacity-0 shadow-pop group-hover:visible group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
    >
      <p className="font-bold">{market.exchange}</p>
      <dl className="mt-1.5 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
        {market.sessions.map((s) => (
          <Fragment key={s.name}>
            <dt className={s.name === current ? 'font-bold text-ink' : 'text-ink-2'}>{s.name}</dt>
            <dd className={`text-right tabular-nums ${s.name === current ? 'font-bold' : ''}`}>
              {wall(s.from)} – {wall(s.to)}
            </dd>
          </Fragment>
        ))}
      </dl>
    </div>
  );
}
