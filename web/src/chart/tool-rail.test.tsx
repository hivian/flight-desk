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
    render(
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
        onFull={onFull}
      />,
    );
    expect(screen.getByRole('button', { name: 'Style du graphique : Bougies pleines' })).toBeTruthy();
    // The flyout's items wait in a popover, out of the accessibility tree until it opens.
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Ligne', hidden: true }));
    expect(onCandleStyle).toHaveBeenCalledWith('area');
    const log = screen.getByRole('button', { name: 'Échelle logarithmique' });
    expect(log.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(log);
    expect(onPriceScale).toHaveBeenCalledWith('logarithm');
    fireEvent.click(screen.getByRole('button', { name: 'Réinitialiser la vue' }));
    expect(onReset).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Plein écran' }));
    expect(onFull).toHaveBeenCalledWith(true);
  });
});
