import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { withTemplateSaved, type ChartPrefs, type IndicatorTemplate } from './chart-prefs.ts';
import { defaultSetting, isIndicatorName, movePane, sanitize, type IndicatorName, type IndicatorSetting } from './indicator-catalog.ts';
import type { LegendAction } from './use-indicators.ts';

type ChosenIndicator = { name: string; params: readonly number[]; benchmark?: string };
// The settings an analysis' indicators take on the chart: seen, even one the trader had hidden or folded.
const settingsOf = (chosen: readonly ChosenIndicator[], list: readonly IndicatorSetting[]) =>
  chosen.flatMap(({ name, params, benchmark }) => {
    if (!isIndicatorName(name)) return [];
    const base = list.find((s) => s.name === name) ?? defaultSetting(name);
    return [sanitize({ ...base, visible: true, collapsed: false, ...(params.length > 0 ? { params: [...params] } : {}), ...(benchmark ? { benchmark } : {}) })];
  });

// The chart's indicators and their templates, as the top bar, the legends and the settings window change them.
export function useIndicatorPrefs(prefs: ChartPrefs, setPrefs: Dispatch<SetStateAction<ChartPrefs>>) {
  const [settingsFor, setSettingsFor] = useState<IndicatorName | null>(null);
  // Sanitized here too: a page kept open across an update holds settings in the shape of the previous version.
  const indicators = useMemo(() => prefs.indicators.map(sanitize), [prefs.indicators]);
  const edit = (change: (list: IndicatorSetting[]) => IndicatorSetting[]) => setPrefs((current) => ({ ...current, indicators: change(current.indicators) }));
  const editTemplates = (change: (list: IndicatorTemplate[]) => IndicatorTemplate[]) =>
    setPrefs((current) => ({ ...current, templates: change(current.templates) }));
  const editOne = (name: IndicatorName, change: (setting: IndicatorSetting) => IndicatorSetting) =>
    edit((list) => list.map((s) => (s.name === name ? change(s) : s)));
  const remove = (name: IndicatorName) => edit((list) => list.filter((s) => s.name !== name));

  const controls = {
    list: indicators,
    // Added with the settings saved as its default, shown and unfolded, else the catalogue's.
    onAdd: (name: IndicatorName) =>
      setPrefs((current) =>
        current.indicators.some((s) => s.name === name)
          ? current
          : { ...current, indicators: [...current.indicators, current.indicatorDefaults[name] ? { ...current.indicatorDefaults[name], visible: true, collapsed: false } : defaultSetting(name)] },
      ),
    onRemove: remove,
    onSettings: setSettingsFor,
  };
  const templates = {
    list: prefs.templates,
    onSave: (name: string) => setPrefs((current) => withTemplateSaved(current, name, crypto.randomUUID())),
    onApply: (id: string) => setPrefs((current) => ({ ...current, indicators: current.templates.find((t) => t.id === id)?.indicators ?? current.indicators })),
    onFavorite: (id: string) => editTemplates((list) => list.map((t) => (t.id === id ? { ...t, favorite: !t.favorite } : t))),
    onRemove: (id: string) => editTemplates((list) => list.filter((t) => t.id !== id)),
  };

  function onLegendAction(name: IndicatorName, action: LegendAction): void {
    switch (action) {
      case 'remove':
        return remove(name);
      case 'settings':
        return setSettingsFor(name);
      case 'up':
      case 'down':
        return edit((list) => movePane(list, name, action === 'up' ? -1 : 1));
      // Bringing an indicator back, by its eye or by unfolding its pane, brings all of it back: a hidden indicator in a
      // folded pane showed nothing whichever button was pressed.
      case 'collapse':
        return editOne(name, (s) => (s.collapsed ? { ...s, collapsed: false, visible: true } : { ...s, collapsed: true }));
      case 'visibility':
        return editOne(name, (s) => (s.visible ? { ...s, visible: false } : { ...s, visible: true, collapsed: false }));
      default: {
        const unknown: never = action;
        return unknown;
      }
    }
  }

  return {
    indicators,
    controls,
    templates,
    onLegendAction,
    // The chart's context menu takes every indicator off at once.
    clearIndicators: () => edit(() => []),
    // The indicators an analysis read the chart by, in place of the chart's: each with its settings, the look the trader
    // gave it kept. An analysis that named none leaves the chart as it is.
    showIndicators: (chosen: readonly ChosenIndicator[]) =>
      edit((list) => {
        const shown = settingsOf(chosen, list);
        return shown.length > 0 ? shown : list;
      }),
    // Whether the chart shows them all already, as `showIndicators` would leave them.
    showsIndicators: (chosen: readonly ChosenIndicator[]) =>
      settingsOf(chosen, indicators).every((wanted) => indicators.some((s) => s.name === wanted.name && s.visible && !s.collapsed && s.params.join() === wanted.params.join() && s.benchmark === wanted.benchmark)),
    // The settings window: the indicator it shows, and every change made in it.
    settings: { setting: indicators.find((s) => s.name === settingsFor) ?? null, panes: indicators, onAction: onLegendAction, onChange: (next: IndicatorSetting) => editOne(next.name, () => next), onSaveDefault: (setting: IndicatorSetting) => setPrefs((current) => ({ ...current, indicatorDefaults: { ...current.indicatorDefaults, [setting.name]: setting } })), onClose: () => setSettingsFor(null) },
  };
}
