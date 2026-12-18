import { useEffect, useState } from 'react';
import { z } from 'zod';
import { CHART_STORAGE_KEY } from '../chart/chart-prefs.ts';

// What the right column shows, how wide it is, and the list on screen there: the page's layout, apart from the chart's
// settings. Per viewer, kept in this browser.
export const ASIDES = ['watchlist', 'objects', 'news'] as const;
export type Aside = (typeof ASIDES)[number];
// The right column's width in pixels, set by dragging its edge.
export const ASIDE_WIDTH = { min: 300, max: 640, initial: 360, step: 20 };

const STORAGE_KEY = 'flight-desk:layout';
// Where the layout was kept before it had its own key: read once, when this one is still empty.
const FORMER_KEY = CHART_STORAGE_KEY;

const DEFAULTS = { aside: 'watchlist' as Aside, asideWidth: ASIDE_WIDTH.initial, watchlist: null as string | null, symbol: null as string | null };
const LayoutPrefs = z.object({
  aside: z.enum(ASIDES).catch(DEFAULTS.aside),
  asideWidth: z.number().min(ASIDE_WIDTH.min).max(ASIDE_WIDTH.max).catch(DEFAULTS.asideWidth),
  watchlist: z.string().nullable().catch(DEFAULTS.watchlist),
  // The stock on screen, back on a reload.
  symbol: z.string().nullable().catch(DEFAULTS.symbol),
});
type LayoutPrefs = z.infer<typeof LayoutPrefs>;

// A page layout as a saved layout kept it: each field back on its default when it does not fit.
export function parseLayoutPage(stored: unknown): LayoutPrefs {
  const parsed = LayoutPrefs.safeParse({ ...DEFAULTS, ...(typeof stored === 'object' && stored !== null ? stored : {}) });
  return parsed.success ? parsed.data : DEFAULTS;
}

export function loadLayoutPrefs(): LayoutPrefs {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(FORMER_KEY) ?? 'null');
    if (stored === null) return DEFAULTS;
    const parsed = LayoutPrefs.safeParse({ ...DEFAULTS, ...(stored as object) });
    return parsed.success ? parsed.data : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function useLayoutPrefs() {
  const [prefs, setPrefs] = useState(loadLayoutPrefs);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Blocked storage: the layout lasts until the page closes.
    }
  }, [prefs]);
  return [prefs, setPrefs] as const;
}
