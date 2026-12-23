import { afterEach, describe, expect, it, vi } from 'vitest';
import { VERSION } from './chart-prefs-migrations.ts';
import { loadChartPrefs, withTemplateSaved } from './chart-prefs.ts';
import { defaultSetting } from './indicator-catalog.ts';

const stored = (value: unknown) => vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(value) });
const level = (color: string) => [70, 50, 30].map((value) => ({ value, color, visible: true }));

afterEach(() => vi.unstubAllGlobals());

describe('loadChartPrefs', () => {
  it('moves settings left on the old defaults to the theme-following ones, and keeps the trader’s own', () => {
    stored({
      version: 4,
      indicators: [
        { name: 'RSI', params: [14, 14], colors: ['series-2', 'series-4'], width: 1.5, visible: true, levels: level('ink-2') },
        { name: 'CCI', params: [20], colors: ['#123456'], width: 1.5, visible: true, levels: [{ value: 100, color: '#abcdef', visible: true }, { value: 0, color: 'ink-2', visible: true }, { value: -100, color: 'ink-2', visible: true }] },
      ],
    });
    const [rsi, cci] = loadChartPrefs().indicators;
    expect(rsi?.colors).toEqual(['series-5', 'series-1']);
    expect(rsi?.levels?.map((l) => l.color)).toEqual(['level', 'level', 'level']);
    expect(cci?.colors).toEqual(['#123456']);
    expect(cci?.levels?.map((l) => l.color)).toEqual(['#abcdef', 'level', 'level']);
  });

  it('moves indicators left on the old rank colours to their roles, moving averages to their horizons', () => {
    stored({
      version: 9,
      indicators: [
        { name: 'MA', params: [20, 50, 200], colors: ['series-1', 'series-2', 'series-3'], width: 1.5, visible: true },
        { name: 'BOLL', params: [20, 2], colors: ['series-2', 'series-1', 'series-2'], width: 1.5, visible: true },
        { name: 'MACD', params: [12, 26, 9], colors: ['series-1', 'series-2'], width: 1.5, visible: true },
        { name: 'EMA', params: [9, 21], colors: ['series-3', 'series-2'], width: 1.5, visible: true },
      ],
    });
    const [ma, boll, macd, ema] = loadChartPrefs().indicators;
    expect(ma?.colors).toEqual(['series-1', 'series-4', 'series-5']);
    expect(boll?.colors).toEqual(['series-5', 'series-1', 'series-5']);
    expect(macd?.colors).toEqual(['series-5', 'series-1']);
    // Chosen by the trader: kept.
    expect(ema?.colors).toEqual(['series-3', 'series-2']);
  });

  it('turns the copper of heavy falling volume red, and keeps a colour the trader picked for it', () => {
    const palette12 = ['series-4', 'series-1', 'level', 'series-3', 'series-3', 'volume-up', 'volume-down'];
    const volumeBars = (colors: string[]) => ({ version: 12, indicators: [{ name: 'VOLB', params: [20, 20, 0, 3, 0.25], colors, width: 1.5, visible: true }] });
    stored(volumeBars(palette12));
    expect(loadChartPrefs().indicators[0]?.colors[1]).toBe('series-6');
    stored(volumeBars(['series-4', '#ff00aa', ...palette12.slice(2)]));
    expect(loadChartPrefs().indicators[0]?.colors[1]).toBe('#ff00aa');
  });

  it('gives the volume bars’ greys of version 3 to the theme, a grey the trader picked stays', () => {
    stored({
      version: 3,
      indicators: [{ name: 'VOLB', params: [20, 30, 0, 3, 0.25], colors: ['#23ac74', '#cb4644', '#e1b850', '#5e93e1', '#884da9', '#67696c', '#111111'], width: 1.5, visible: true }],
    });
    expect(loadChartPrefs().indicators[0]?.colors.slice(5)).toEqual(['volume-up', '#111111']);
  });

  it('gives Bollinger and the profile of version 11 the oscillators’ ink and copper, a colour the trader picked stays', () => {
    stored({
      version: 11,
      indicators: [
        { name: 'BOLL', params: [20, 2], colors: ['series-4', 'series-1', 'series-4'], width: 1.5, visible: true },
        { name: 'VRVP', params: [24, 70, 30], colors: ['series-4', 'series-4', '#111111'], width: 1.5, visible: true },
      ],
    });
    const [boll, profile] = loadChartPrefs().indicators;
    expect(boll?.colors).toEqual(['series-5', 'series-1', 'series-5']);
    expect(profile?.colors).toEqual(['series-4', 'series-4', '#111111']);
  });

  it('gives the profile and the opens of version 14 their new colours, the four opens of an older layout too, a colour the trader picked stays', () => {
    const opens = ['ink-2', 'series-3', 'series-4', 'series-5'];
    const of = (name: string, params: number[], colors: string[]) => {
      stored({ version: 14, indicators: [{ name, params, colors, width: 1.5, visible: true }] });
      return loadChartPrefs().indicators[0]?.colors;
    };
    const newOpens = ['ink-2', 'open-week', 'open-month', 'series-5'];
    expect(of('VRVP', [150, 70, 30], ['series-5', 'series-5', 'series-1'])).toEqual(['profile', 'profile', 'profile-poc']);
    expect(of('VRVP', [150, 70, 30], ['series-5', 'series-5', '#111111'])).toEqual(['series-5', 'series-5', '#111111']);
    expect(of('DWMYO', [], [...opens, ...opens])).toEqual([...newOpens, ...newOpens]);
    expect(of('DWMYO', [], opens)).toEqual([...newOpens, ...newOpens]);
    expect(of('DWMYO', [], ['ink-2', 'series-3', '#111111', 'series-5'])?.slice(0, 4)).toEqual(['ink-2', 'series-3', '#111111', 'series-5']);
  });

  it('moves the churn bars of version 10 off the white, a colour the trader picked stays', () => {
    stored({
      version: 10,
      indicators: [{ name: 'VOLB', params: [20, 30, 0, 3, 0.25], colors: ['series-4', 'series-1', 'level', 'series-5', '#111111', 'volume-up', 'volume-down'], width: 1.5, visible: true }],
    });
    expect(loadChartPrefs().indicators[0]?.colors.slice(3, 5)).toEqual(['series-3', '#111111']);
  });

  it("reads the trade tool's figures one by one, the former single switch standing for each", () => {
    const drawing = { magnet: 'normal', lastMagnet: 'weak_magnet', locked: false, hidden: false, recent: {} };
    stored({ version: VERSION, drawing: { ...drawing, planInfo: false } });
    expect(Object.values(loadChartPrefs().drawing.planInfo)).toEqual([false, false, false, false, false, false, false]);
    // Stored before the ATR and ADR distances: those shown, the choices made kept.
    stored({ version: VERSION, drawing: { ...drawing, planInfo: { prices: true, amounts: false, r: true, percent: false, shares: true } } });
    expect(loadChartPrefs().drawing.planInfo).toEqual({ prices: true, amounts: false, r: true, percent: false, atr: true, adr: true, shares: true });
    // Stored when the ATR and the ADR were one figure: its choice for both.
    stored({ version: VERSION, drawing: { ...drawing, planInfo: { prices: true, amounts: true, r: true, percent: true, volatility: false, shares: true } } });
    expect(loadChartPrefs().drawing.planInfo).toMatchObject({ atr: false, adr: false, shares: true });
    stored({ version: VERSION, drawing });
    expect(Object.values(loadChartPrefs().drawing.planInfo).every(Boolean)).toBe(true);
  });

  it('keeps the lines the trader unticked', () => {
    stored({ version: 5, indicators: [{ name: 'RSI', params: [14, 14], colors: ['series-5', 'series-1'], width: 1.5, visible: true, levels: level('level'), hiddenLines: [1] }] });
    expect(loadChartPrefs().indicators[0]?.hiddenLines).toEqual([1]);
  });

  it('keeps each line’s stroke, and drops one it does not know', () => {
    stored({ version: VERSION, indicators: [{ name: 'MA', params: [20, 200], colors: ['series-1', 'series-5'], width: 1.5, visible: true, dashes: ['solid', 'dotted'] }] });
    expect(loadChartPrefs().indicators[0]?.dashes).toEqual(['solid', 'dotted']);
    stored({ version: VERSION, indicators: [{ name: 'MA', params: [20], colors: ['series-1'], width: 1.5, visible: true, dashes: ['wavy'] }] });
    expect(loadChartPrefs().indicators[0]?.dashes).toBeUndefined();
  });
});

describe('templates', () => {
  it('moves a template saved before the colour changes, as the indicators on screen, and dates it', () => {
    const teal = { name: 'BOLL', params: [20, 2], colors: ['series-4', 'series-1', 'series-4'], width: 1.5, visible: true };
    stored({ version: VERSION, indicators: [], templates: [{ id: 't', name: 'Ancien', favorite: false, indicators: [teal] }] });
    const [template] = loadChartPrefs().templates;
    expect(template?.indicators[0]?.colors).toEqual(defaultSetting('BOLL').colors);
    expect(template?.version).toBe(VERSION);
  });
});

describe('withTemplateSaved', () => {
  it('adds a template of the indicators on screen, and replaces one of the same name, whatever its case, keeping its favourite', () => {
    const base = { ...loadChartPrefsDefaults(), indicators: [defaultSetting('MA')] };
    const saved = withTemplateSaved(base, 'Swing', 'a');
    expect(saved.templates).toEqual([{ id: 'a', name: 'Swing', favorite: false, indicators: [defaultSetting('MA')], version: VERSION }]);

    const favourite = { ...saved, templates: saved.templates.map((t) => ({ ...t, favorite: true })), indicators: [defaultSetting('RSI')] };
    const replaced = withTemplateSaved(favourite, 'swing', 'b');
    expect(replaced.templates).toEqual([{ id: 'a', name: 'Swing', favorite: true, indicators: [defaultSetting('RSI')], version: VERSION }]);
  });
});

function loadChartPrefsDefaults() {
  vi.stubGlobal('localStorage', { getItem: () => null });
  return loadChartPrefs();
}
