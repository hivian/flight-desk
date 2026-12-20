// Days, weeks and the session summary are Paris ones, whatever the zone of the machine or the browser: every date the
// desk reckons with goes through here, by instant, never through the process's local time.
export const PARIS_TIME_ZONE = 'Europe/Paris';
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
export function zonedParts(at: number, timeZone = PARIS_TIME_ZONE) {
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

// A day as YYYY-MM-DD, in Paris.
export function parisDay(at: number): string {
  const { year, month, day } = zonedParts(at);
  return dayText(year, month, day);
}

// A real calendar day (2026-13-45 and 2026-02-31 are none).
export function isDay(text: unknown): text is string {
  const match = typeof text === 'string' ? DAY.exec(text) : null;
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const dayParts = (day: string) => DAY.exec(day)!.slice(1).map(Number) as [number, number, number];

// The instant a Paris day starts, or reaches `hour`:`minute`.
export const parisTime = (day: string, hour = 0, minute = 0) => zonedTime(PARIS_TIME_ZONE, ...dayParts(day), hour, minute);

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

export const parisMonday = (at: number) => mondayOfDay(parisDay(at));
