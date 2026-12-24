// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { CHART_STORAGE_KEY, useChartPrefs } from './chart-prefs.ts';
import { useIndicatorPrefs } from './use-indicator-prefs.ts';
import { useLayoutPrefs } from '../shell/layout-prefs.ts';

// The chart's indicators as the page keeps them: added once each, moved, folded, hidden, set, cleared, saved as a
// template and applied again; every change written to the browser's storage.
const setUp = () =>
  renderHook(() => {
    const [prefs, setPrefs] = useChartPrefs();
    return { prefs, ...useIndicatorPrefs(prefs, setPrefs) };
  });
const names = (list: { name: string }[]) => list.map((s) => s.name);

describe('indicator preferences', () => {
  beforeEach(() => localStorage.clear());

  it('adds an indicator with the settings saved as its default, shown, and reads them back from the storage', () => {
    const { result } = setUp();
    act(() => result.current.controls.onAdd('RSI'));
    const rsi = result.current.indicators.find((s) => s.name === 'RSI')!;
    act(() => result.current.settings.onSaveDefault({ ...rsi, params: rsi.params.map((p) => p + 7), visible: false }));
    act(() => result.current.controls.onRemove('RSI'));
    act(() => result.current.controls.onAdd('RSI'));
    expect(result.current.indicators.find((s) => s.name === 'RSI')).toMatchObject({ params: rsi.params.map((p) => p + 7), visible: true });
    expect(setUp().result.current.prefs.indicatorDefaults.RSI?.params).toEqual(rsi.params.map((p) => p + 7));
  });

  it('adds each indicator once, moves, folds, hides and removes them from their legend, and keeps them in the storage', () => {
    const { result } = setUp();
    // From an empty chart: a new page opens with the moving averages and the volume bars.
    expect(names(result.current.indicators)).toEqual(['MA', 'VOLB']);
    act(() => result.current.clearIndicators());
    act(() => result.current.controls.onAdd('RSI'));
    act(() => result.current.controls.onAdd('MACD'));
    act(() => result.current.controls.onAdd('RSI'));
    expect(names(result.current.indicators)).toEqual(['RSI', 'MACD']);
    act(() => result.current.onLegendAction('MACD', 'up'));
    expect(names(result.current.indicators)).toEqual(['MACD', 'RSI']);
    act(() => result.current.onLegendAction('MACD', 'down'));
    act(() => result.current.onLegendAction('RSI', 'collapse'));
    act(() => result.current.onLegendAction('RSI', 'visibility'));
    expect(result.current.indicators.find((s) => s.name === 'RSI')).toMatchObject({ collapsed: true, visible: false });
    // Hidden in a folded pane, the eye brings it back whole: shown and unfolded. Folded again then unfolded: shown too.
    act(() => result.current.onLegendAction('RSI', 'visibility'));
    expect(result.current.indicators.find((s) => s.name === 'RSI')).toMatchObject({ collapsed: false, visible: true });
    act(() => result.current.onLegendAction('RSI', 'visibility'));
    act(() => result.current.onLegendAction('RSI', 'collapse'));
    act(() => result.current.onLegendAction('RSI', 'collapse'));
    expect(result.current.indicators.find((s) => s.name === 'RSI')).toMatchObject({ collapsed: false, visible: true });
    act(() => result.current.onLegendAction('MACD', 'remove'));
    expect(names(result.current.indicators)).toEqual(['RSI']);
    expect(JSON.parse(localStorage.getItem(CHART_STORAGE_KEY)!).indicators.map((s: { name: string }) => s.name)).toEqual(['RSI']);
  });

  it('puts an analysis’ indicators in place of the chart’s, with their settings, and leaves the chart when it names none', () => {
    const { result } = setUp();
    act(() => result.current.onLegendAction('MA', 'collapse'));
    act(() => result.current.onLegendAction('MA', 'visibility'));
    const chosen = [{ name: 'MA', params: [10] }, { name: 'RSI', params: [] }, { name: 'XYZ', params: [] }];
    expect(result.current.showsIndicators(chosen)).toBe(false);
    act(() => result.current.showIndicators(chosen));
    expect(result.current.showsIndicators(chosen)).toBe(true);
    expect(names(result.current.indicators)).toEqual(['MA', 'RSI']);
    // Its settings the analysis', and seen: hidden and folded before, showing it did nothing (24 Dec. 2026).
    expect(result.current.indicators[0]).toMatchObject({ params: [10], collapsed: false, visible: true });
    act(() => result.current.onLegendAction('RSI', 'visibility'));
    expect(result.current.showsIndicators(chosen)).toBe(false);
    act(() => result.current.showIndicators([]));
    expect(names(result.current.indicators)).toEqual(['MA', 'RSI']);
  });

  it('opens one indicator’s settings, changes it, and clears them all', () => {
    const { result } = setUp();
    act(() => result.current.controls.onAdd('MA'));
    act(() => result.current.onLegendAction('MA', 'settings'));
    expect(result.current.settings.setting?.name).toBe('MA');
    act(() => result.current.settings.onChange({ ...result.current.settings.setting!, params: [10, 30] }));
    expect(result.current.indicators[0]!.params).toEqual([10, 30]);
    act(() => result.current.settings.onClose());
    expect(result.current.settings.setting).toBeNull();
    act(() => result.current.clearIndicators());
    expect(result.current.indicators).toEqual([]);
  });

  it('saves the indicators as a template, favours it, applies it again, and removes it', () => {
    const { result } = setUp();
    act(() => result.current.clearIndicators());
    act(() => result.current.controls.onAdd('BOLL'));
    act(() => result.current.templates.onSave('Bands'));
    const [template] = result.current.templates.list;
    expect(template).toMatchObject({ name: 'Bands', favorite: false });
    act(() => result.current.clearIndicators());
    act(() => result.current.templates.onApply(template!.id));
    expect(names(result.current.indicators)).toEqual(['BOLL']);
    act(() => result.current.templates.onFavorite(template!.id));
    expect(result.current.templates.list[0]!.favorite).toBe(true);
    act(() => result.current.templates.onRemove(template!.id));
    expect(result.current.templates.list).toEqual([]);
  });

  it('keeps the layout of the page across a reload', () => {
    const { result } = renderHook(() => useLayoutPrefs());
    act(() => result.current[1]((current) => ({ ...current, aside: 'news', symbol: 'MXWO1!' })));
    expect(renderHook(() => useLayoutPrefs()).result.current[0]).toMatchObject({ aside: 'news', symbol: 'MXWO1!' });
  });
});
