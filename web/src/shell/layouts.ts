import { z } from 'zod';
import { NAME_LENGTH } from '../../../shared/schemas.ts';
import { locale } from '../format.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// A layout as TradingView saves one: the whole chart (stock, unit of time and favourites, style and scale, session,
// indicators with their settings, drawing settings) and the page around it (the right column, its width, the list),
// under a name, kept by the engine with the other preferences. The indicator templates stay apart, common to all.
const LAYOUTS_STORAGE_KEY = 'flight-desk:layouts';
const LAYOUTS_MAX = 50;
export const Layout = z.object({
  name: z.string().min(1).max(NAME_LENGTH),
  // The chart's stored settings, read back through chart-prefs' own parser, templates left out.
  chart: z.record(z.string(), z.unknown()),
  page: z.object({
    aside: z.string(),
    asideWidth: z.number(),
    watchlist: z.string().nullable(),
    symbol: z.string().nullable(),
  }),
});
export type Layout = z.infer<typeof Layout>;
const byName = (a: Layout, b: Layout) => a.name.localeCompare(b.name, locale());

export function parseLayouts(stored: unknown): Layout[] {
  const parsed = z.array(Layout).safeParse(stored);
  return parsed.success ? parsed.data.filter((l, i) => parsed.data.findIndex((o) => o.name === l.name) === i).sort(byName) : [];
}

function loadLayouts(): Layout[] {
  try {
    return parseLayouts(JSON.parse(localStorage.getItem(LAYOUTS_STORAGE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

export function useLayouts() {
  const [layouts, setLayouts] = useRemotePrefs<Layout[]>('layouts', LAYOUTS_STORAGE_KEY, loadLayouts, parseLayouts);
  return {
    layouts,
    // Saved under a name taken already, it replaces that layout.
    save: (layout: Layout) => setLayouts((current) => [...current.filter((l) => l.name !== layout.name), layout].sort(byName).slice(0, LAYOUTS_MAX)),
    remove: (name: string) => setLayouts((current) => current.filter((l) => l.name !== name)),
  };
}
