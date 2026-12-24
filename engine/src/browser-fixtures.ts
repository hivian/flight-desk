import type { BrowserContext, Page } from 'playwright';
import { deskDay, MINUTE_MS } from '../../shared/time.ts';
import { MANTRA_READ_KEY } from '../../web/src/shell/mantra.ts';

// What the browser tests set on the page they drive: they know the page as the trader's browser does, where the
// engine's own fixtures (test-fixtures.ts) never read it.
// The page shows dates in its browser's locale and time zone: the browser tests open one set as the trader's.
export const TRADER_BROWSER = { locale: 'fr-FR', timezoneId: 'Europe/Paris' };
// The morning mantra (MantraGate) holds a fresh browser twenty seconds at the day's first opening: read for the day,
// its dialog stays closed.
export const mantraRead = async (target: Page | BrowserContext) => {
  // The page on the engine's clock (e2e-clock.ts), which `performance` still tells apart from the machine's.
  const shift = Math.round(Date.now() - performance.timeOrigin - performance.now());
  if (Math.abs(shift) > MINUTE_MS) await target.addInitScript(shiftDate, shift);
  await target.addInitScript(([key, day]) => localStorage.setItem(key, day), [MANTRA_READ_KEY, deskDay(Date.now())] as const);
};

// The dates read from the clock moved by `ms`, time going by as before. Sent to the page as it is written: nothing here
// may come from outside it.
export function shiftDate(ms: number): void {
  const Real = globalThis.Date;
  globalThis.Date = new Proxy(Real, {
    construct: (_, args: [], target) => Reflect.construct(Real, args.length > 0 ? args : [Real.now() + ms], target) as object,
    get: (_, key) => (key === 'now' ? () => Real.now() + ms : Reflect.get(Real, key)),
  });
}
