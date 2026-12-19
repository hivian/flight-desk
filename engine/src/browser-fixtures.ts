import type { BrowserContext, Page } from 'playwright';
import { parisDay } from '../../shared/time.ts';
import { FIRST_STEPS_KEY } from '../../web/src/shell/first-steps.ts';
import { MANTRA_READ_KEY } from '../../web/src/shell/mantra.ts';

// What the browser tests set on the page they drive: they know the page as the trader's browser does, where the
// engine's own fixtures (test-fixtures.ts) never read it.
// The page shows dates in its browser's locale and time zone: the browser tests open one set as the trader's.
export const TRADER_BROWSER = { locale: 'fr-FR', timezoneId: 'Europe/Paris' };
// The morning mantra (MantraGate) holds a fresh browser twenty seconds at the day's first opening: read for the day,
// its dialog stays closed.
export const mantraRead = (target: Page | BrowserContext) => target.addInitScript(([key, day]) => localStorage.setItem(key, day), [MANTRA_READ_KEY, parisDay(Date.now())] as const);
// A trader back at the desk: the mantra read, and the First steps guide hidden, its card sitting over the chart's lower
// left where the tests click and double-click.
export const returningTrader = async (target: Page | BrowserContext) => {
  await mantraRead(target);
  await target.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ done: [], hidden: true })), FIRST_STEPS_KEY);
};
