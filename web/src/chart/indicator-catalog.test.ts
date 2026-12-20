import { describe, expect, it } from 'vitest';
import { ANALYSIS_INDICATORS_MAX, AnalysisRequest } from '../../../shared/schemas.ts';
import { INDICATOR_NAMES, defaultSetting, movePane, sanitize, shownIndicators, withParams, type IndicatorName, type IndicatorSetting, paramsText } from './indicator-catalog.ts';

describe('sanitize', () => {
  it('gives back the default levels when they were stored in an older shape', () => {
    const stored = { ...defaultSetting('RSI'), params: [21, 9], levels: [70, 50, 30] } as unknown as IndicatorSetting;
    const fixed = sanitize(stored);
    expect(fixed.params).toEqual([21, 9]);
    expect(fixed.levels?.map((l) => l.value)).toEqual([70, 50, 30]);
  });

  it('falls back to the defaults for parameters the catalog no longer accepts, and repairs the colours', () => {
    expect(sanitize({ ...defaultSetting('MACD'), params: [12, 26] }).params).toEqual([12, 26, 9]);
    expect(sanitize({ ...defaultSetting('BOLL'), colors: ['series-1'] }).colors).toHaveLength(3);
  });
});

describe('withParams', () => {
  it('colours a moving average by its horizon, keeps each line its colour, and never repeats one', () => {
    // 20 short in copper, 50 medium in teal, 200 very long in white.
    expect(defaultSetting('MA').colors).toEqual(['series-1', 'series-4']);
    expect(withParams(defaultSetting('MA'), [20, 50, 200]).colors).toEqual(['series-1', 'series-4', 'series-5']);
    // A second short average takes the next free hue rather than copper again.
    expect(withParams(defaultSetting('MA'), [20, 50, 9]).colors).toEqual(['series-1', 'series-4', 'series-3']);
    const recoloured = { ...defaultSetting('MA'), colors: ['series-2', 'series-4'] as IndicatorSetting['colors'] };
    expect(withParams(recoloured, [20, 50, 100]).colors).toEqual(['series-2', 'series-4', 'series-3']);
  });

  it('gives every indicator its roles: an oscillator in white with its signal in copper', () => {
    expect(defaultSetting('RSI').colors).toEqual(['series-5', 'series-1']);
    expect(defaultSetting('MACD').colors).toEqual(['series-5', 'series-1']);
    expect(defaultSetting('DMI').colors).toEqual(['series-4', 'series-3', 'series-5', 'series-1']);
    expect(defaultSetting('BOLL').colors).toEqual(['series-5', 'series-1', 'series-5']);
  });
});

describe('the opens of the periods before', () => {
  it('come hidden in a new setting, and are appended hidden to one saved before, its colours kept', () => {
    expect(defaultSetting('DWMYO').hiddenLines).toEqual([4, 5, 6, 7]);
    const saved = { ...defaultSetting('DWMYO'), colors: ['series-1', 'series-2', 'series-3', 'series-4'] as IndicatorSetting['colors'], hiddenLines: [0] };
    const repaired = sanitize(saved);
    expect(repaired.colors.slice(0, 4)).toEqual(['series-1', 'series-2', 'series-3', 'series-4']);
    expect(repaired.colors).toHaveLength(8);
    expect(repaired.hiddenLines).toEqual([0, 4, 5, 6, 7]);
  });
});

describe('paramsText', () => {
  it('writes a choice by its name, the numbers in the desk’s language', () => {
    expect(paramsText(defaultSetting('VOLSTOP'))).toBe('ADR · 20 · 1,5');
    expect(paramsText({ ...defaultSetting('VOLSTOP'), params: [0, 14, 2] })).toBe('ATR · 14 · 2');
  });
});

describe('movePane', () => {
  const list = ['MA', 'RSI', 'BOLL', 'MACD', 'VOLB'].map((name) => defaultSetting(name as IndicatorName));
  const names = (settings: IndicatorSetting[]) => settings.map((s) => s.name);

  it('swaps a pane with its neighbour among the panes, the price indicators left in place', () => {
    expect(names(movePane(list, 'MACD', -1))).toEqual(['MA', 'MACD', 'BOLL', 'RSI', 'VOLB']);
    expect(names(movePane(list, 'MACD', 1))).toEqual(['MA', 'RSI', 'BOLL', 'VOLB', 'MACD']);
  });

  it('leaves the list as it is past either end', () => {
    expect(names(movePane(list, 'RSI', -1))).toEqual(names(list));
    expect(names(movePane(list, 'VOLB', 1))).toEqual(names(list));
    expect(names(movePane(list, 'MA', 1))).toEqual(names(list));
  });
});

describe('shownIndicators', () => {
  it('gives Hermes the indicators on screen with the trader\'s settings, not one turned off, and the request takes them', () => {
    const chart: IndicatorSetting[] = [
      withParams(defaultSetting('RSI'), [21, 9]),
      { ...defaultSetting('RS'), benchmark: 'SMH' },
      { ...defaultSetting('MACD'), visible: false },
      defaultSetting('R40'),
    ];
    const shown = shownIndicators(chart);
    expect(shown).toEqual([
      { name: 'RSI', params: [21, 9] },
      { name: 'RS', params: defaultSetting('RS').params, benchmark: 'SMH' },
      { name: 'R40', params: defaultSetting('R40').params },
    ]);
    expect(AnalysisRequest.parse({ symbol: 'NVDA', period: '4h', indicators: shown, session: 'extended' })).toMatchObject({ indicators: shown, session: 'extended' });
  });

  it('sends a chart with every indicator of the catalog shown, which the request takes whole', () => {
    expect(INDICATOR_NAMES.length).toBeLessThanOrEqual(ANALYSIS_INDICATORS_MAX);
    const all = shownIndicators(INDICATOR_NAMES.map((name) => defaultSetting(name)));
    expect(AnalysisRequest.parse({ symbol: 'NVDA', period: '1D', indicators: all }).indicators).toHaveLength(INDICATOR_NAMES.length);
  });
});
