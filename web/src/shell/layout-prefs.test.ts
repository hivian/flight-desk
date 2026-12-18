import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHART_STORAGE_KEY } from '../chart/chart-prefs.ts';
import { ASIDE_WIDTH, loadLayoutPrefs } from './layout-prefs.ts';

const storage = (items: Record<string, string>) => vi.stubGlobal('localStorage', { getItem: (key: string) => items[key] ?? null, setItem: () => undefined });
const DEFAULTS = { aside: 'watchlist', asideWidth: ASIDE_WIDTH.initial, watchlist: null, symbol: null };

describe('layout preferences', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts on the defaults, then reads the column, the list and the stock on screen kept', () => {
    storage({});
    expect(loadLayoutPrefs()).toEqual(DEFAULTS);
    storage({ 'flight-desk:layout': JSON.stringify({ aside: 'news', asideWidth: 420, watchlist: 'w1', symbol: 'MXWO1!' }) });
    expect(loadLayoutPrefs()).toEqual({ aside: 'news', asideWidth: 420, watchlist: 'w1', symbol: 'MXWO1!' });
  });

  it('puts back the default of a value out of bounds, reads the former chart key, and survives a damaged or blocked storage', () => {
    storage({ 'flight-desk:layout': JSON.stringify({ asideWidth: 5000, aside: 'calendar', symbol: 'AIR' }) });
    expect(loadLayoutPrefs()).toEqual({ ...DEFAULTS, symbol: 'AIR' });
    storage({ [CHART_STORAGE_KEY]: JSON.stringify({ aside: 'news' }) });
    expect(loadLayoutPrefs().aside).toBe('news');
    storage({ 'flight-desk:layout': '{damaged' });
    expect(loadLayoutPrefs()).toEqual(DEFAULTS);
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(loadLayoutPrefs()).toEqual(DEFAULTS);
  });
});
