import type { BrowserContext, Page } from 'playwright';
import { parisDay } from '../../shared/time.ts';
import { MANTRA_READ_KEY } from '../../web/src/shell/mantra.ts';

// What the browser tests set on the page they drive: they know the page as the trader's browser does, where the
// engine's own fixtures (test-fixtures.ts) never read it.
// The page shows dates in its browser's locale and time zone: the browser tests open one set as the trader's.
export const TRADER_BROWSER = { locale: 'fr-FR', timezoneId: 'Europe/Paris' };
// The morning mantra (MantraGate) holds a fresh browser twenty seconds at the day's first opening: the browser tests
// The morning mantra read for the day: the dialog stays closed.
export const mantraRead = (target: Page | BrowserContext) => target.addInitScript(([key, day]) => localStorage.setItem(key, day), [MANTRA_READ_KEY, parisDay(Date.now())] as const);
