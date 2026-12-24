// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSetting } from '../chart/indicator-catalog.ts';
import { IndicatorSettings } from './IndicatorSettings.tsx';

describe('an indicator’s settings', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sets each line plain, dashed or dotted, by the button beside its colour', () => {
    const onChange = vi.fn();
    const setting = defaultSetting('MA');
    render(<IndicatorSettings setting={setting} panes={[]} onAction={() => undefined} benchmarks={[]} onChange={onChange} onSaveDefault={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'period 2 line: solid, click for dashed' }));
    const changed = onChange.mock.lastCall![0];
    expect(changed.dashes[1]).toBe('dashed');
    expect(changed.dashes.filter((d: string) => d !== 'solid')).toEqual(['dashed']);
    cleanup();
    render(<IndicatorSettings setting={{ ...defaultSetting('RSI'), dashes: ['dotted', 'solid'] }} panes={[]} onAction={() => undefined} benchmarks={[]} onChange={onChange} onSaveDefault={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /^RSI line: dotted, click for solid$/ }));
    // Back to all plain: nothing kept.
    expect(onChange.mock.lastCall![0].dashes).toBeUndefined();
  });

  it('has what the legend’s buttons do on a phone, each named: a pane folded and moved, one on the prices only hidden or taken off', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const panes = (['VRVP', 'RSI', 'MACD'] as const).map(defaultSetting);
    const [onAction, onClose] = [vi.fn(), vi.fn()];
    const show = (setting: (typeof panes)[number]) => {
      cleanup();
      render(<IndicatorSettings setting={setting} panes={panes} onAction={onAction} benchmarks={[]} onChange={() => undefined} onSaveDefault={() => undefined} onClose={onClose} />);
      return within(screen.getByRole('group', { name: 'On the chart', hidden: true })).getAllByRole<HTMLButtonElement>('button', { hidden: true });
    };
    const named = (buttons: HTMLButtonElement[]) => buttons.map((button) => `${button.textContent}${button.disabled ? ' (off)' : ''}`);
    expect(named(show(panes[0]!))).toEqual(['Hide', 'Remove']);
    expect(named(show({ ...panes[2]!, visible: false, collapsed: true }))).toEqual(['Show', 'Unfold', 'Move up', 'Move down (off)', 'Remove']);
    const buttons = show(panes[1]!);
    expect(named(buttons)).toEqual(['Hide', 'Fold', 'Move up (off)', 'Move down', 'Remove']);
    expect(screen.queryByText('Show on the chart')).toBeNull();
    for (const button of buttons) fireEvent.click(button);
    expect(onAction.mock.calls).toEqual([['RSI', 'visibility'], ['RSI', 'collapse'], ['RSI', 'down'], ['RSI', 'remove']]);
    // Taken off, its window goes with it.
    expect(onClose).toHaveBeenCalledOnce();
  });
});
