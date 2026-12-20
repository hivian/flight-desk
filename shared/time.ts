// Days, weeks and the session summary are the desk's, in its zone whatever the browser's: every date the desk reckons
// with goes through here, by instant. The zone is TZ when it names one, else the machine's; the page takes the
// engine's at login (setDeskTimeZone).
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
const isTimeZone = (zone: string) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone !== undefined;
  } catch {
    return false;
  }
};
// An invalid TZ dropped: Node would run on UTC and name no zone, the machine's zone is the one meant.
if (env?.TZ !== undefined && !isTimeZone(env.TZ)) delete env.TZ;
export let deskTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const setDeskTimeZone = (zone: string) => {
  if (isTimeZone(zone)) deskTimeZone = zone;
};
export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
// Whole days from `today` to `date`, both YYYY-MM-DD; negative once past.
export const daysUntil = (date: string, today: string) => Math.round((Date.parse(date) - Date.parse(today)) / DAY_MS);
export const WEEK_DAYS = 7;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const formatters = new Map<string, Intl.DateTimeFormat>();
const partsFormat = (timeZone: string) => {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, format);
  }
  return format;
};
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// The wall clock of `timeZone` at an instant; weekday 0 is Monday.
export function zonedParts(at: number, timeZone = deskTimeZone) {
  const parts = partsFormat(timeZone).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  return {
    year: Number(part('year')),
    month: Number(part('month')),
    day: Number(part('day')),
    hour: Number(part('hour')),
    minute: Number(part('minute')),
    second: Number(part('second')),
    weekday: WEEKDAYS.indexOf(part('weekday')),
  };
}

// The wall clock of `timeZone` minus UTC, at an instant.
const offsetAt = (at: number, timeZone: string) => {
  const p = zonedParts(at, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
};

// The instant a wall clock of `timeZone` shows (month 1 to 12). Twice through the offset, for a time on a change of hour.
export function zonedTime(timeZone: string, year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  return wall - offsetAt(wall - offsetAt(wall, timeZone), timeZone);
}

export const pad = (n: number) => String(n).padStart(2, '0');
const dayText = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;

// A day as YYYY-MM-DD, the desk's.
export function deskDay(at: number): string {
  const { year, month, day } = zonedParts(at);
  return dayText(year, month, day);
}


const dayParts = (day: string) => DAY.exec(day)!.slice(1).map(Number) as [number, number, number];

// The instant a desk's day starts, or reaches `hour`:`minute`.
export const deskTime = (day: string, hour = 0, minute = 0) => zonedTime(deskTimeZone, ...dayParts(day), hour, minute);

export function addDays(day: string, days: number): string {
  const [year, month, date] = dayParts(day);
  const moved = new Date(Date.UTC(year, month - 1, date + days));
  return dayText(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
}

// The Monday of a day's week.
export function mondayOfDay(day: string): string {
  const [year, month, date] = dayParts(day);
  return addDays(day, -((new Date(Date.UTC(year, month - 1, date)).getUTCDay() + 6) % WEEK_DAYS));
}

export const deskMonday = (at: number) => mondayOfDay(deskDay(at));
