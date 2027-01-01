// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseChartPrefs } from './chart-prefs.ts';
import { ToolRail } from './ToolRail.tsx';

describe('ToolRail', () => {
  afterEach(() => cleanup());

  it('holds the chart’s look at its foot: the candle style, the log scale, the view put back, the whole screen', () => {
    const onCandleStyle = vi.fn();
    const onPriceScale = vi.fn();
    const onReset = vi.fn();
    const onFull = vi.fn();
    const rail = (full?: typeof onFull) => (
      <ToolRail
        activeTool={null}
        planSide={null}
        canPlan
        prefs={parseChartPrefs({}).drawing}
        symbol="AIR"
        onTool={() => undefined}
        onPrefs={() => undefined}
        onPlan={() => undefined}
        onClear={() => undefined}
        style={{ candleStyle: 'candle_solid', onCandleStyle, priceScale: 'normal', onPriceScale }}
        onReset={onReset}
        full={false}
        onFull={full}
      />
    );
    const { rerender } = render(rail(onFull));
    expect(screen.getByRole('button', { name: 'Chart style: Solid candles' })).toBeTruthy();
    // The flyout's items wait in a popover, out of the accessibility tree until it opens.
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Line', hidden: true }));
    expect(onCandleStyle).toHaveBeenCalledWith('area');
    const log = screen.getByRole('button', { name: 'Logarithmic scale' });
    expect(log.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(log);
    expect(onPriceScale).toHaveBeenCalledWith('logarithm');
    fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
    expect(onReset).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(onFull).toHaveBeenCalledWith(true);
    // Not to be had for now, the button goes: it would do nothing.
    rerender(rail());
    expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull();
  });
});
