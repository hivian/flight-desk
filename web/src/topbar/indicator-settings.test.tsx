// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSetting } from '../chart/indicator-catalog.ts';
import { IndicatorSettings } from './IndicatorSettings.tsx';

describe('an indicator’s settings', () => {
  afterEach(cleanup);

  it('sets each line plain, dashed or dotted, by the button beside its colour', () => {
    const onChange = vi.fn();
    const setting = defaultSetting('MA');
    render(<IndicatorSettings setting={setting} benchmarks={[]} onChange={onChange} onSaveDefault={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Trait de la période 2 : trait plein, clic pour tirets' }));
    const changed = onChange.mock.lastCall![0];
    expect(changed.dashes[1]).toBe('dashed');
    expect(changed.dashes.filter((d: string) => d !== 'solid')).toEqual(['dashed']);
    cleanup();
    render(<IndicatorSettings setting={{ ...defaultSetting('RSI'), dashes: ['dotted', 'solid'] }} benchmarks={[]} onChange={onChange} onSaveDefault={() => undefined} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /^Trait de RSI : pointillés, clic pour trait plein$/ }));
    // Back to all plain: nothing kept.
    expect(onChange.mock.lastCall![0].dashes).toBeUndefined();
  });
});
