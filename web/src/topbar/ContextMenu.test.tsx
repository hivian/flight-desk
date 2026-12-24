// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MarketContext } from '../../../shared/market-context.ts';
import { ContextMenu } from './ContextMenu.tsx';

const NVDA: MarketContext = {
  symbol: 'NVDA',
  at: 0,
  shortable: { level: 'hard', shares: 1200 },
  impliedVolatility: { currentPct: 41.6, rankPct: 62, percentilePct: 70, lowPct: 30, highPct: 58, days: 250 },
  relativeStrength: [
    { benchmark: 'SPX', sessions: 20, stockPct: 8, benchmarkPct: 2, differencePct: 6 },
    { benchmark: 'SMH', sessions: 20, stockPct: 8, benchmarkPct: 11, differencePct: -3 },
  ],
  regime: { vix: 15.4, spx: { last: 7000, ma50: 6900, ma200: null } },
  impliedMove: [
    { kind: 'nearest', expiry: '20261224', strike: 180, straddle: 7.2, spot: 180, movePct: 4 },
    { kind: 'earnings', expiry: '20270226', strike: 180, straddle: 21.6, spot: 180, movePct: 12 },
  ],
};
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the market context of a stock', () => {
  it('says the volatility and the strength on its button, the rest in its menu, and only what the broker gave', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('NVDA') ? answer(NVDA) : url.endsWith('AIR') ? answer({ ...NVDA, symbol: 'AIR', shortable: { level: null, shares: null }, impliedVolatility: null, relativeStrength: [], impliedMove: [], regime: { vix: null, spx: null } }) : answer({ error: 'No context.' }, 404))));
    const { rerender, container } = render(<ContextMenu symbol="NVDA" />);
    const button = await screen.findByRole('button', { name: 'Market context of NVDA' });
    expect(button.textContent!.replace(/\s/g, ' ')).toMatch(/^IV 42% · RS \+6%$/);
    const said = container.textContent!.replace(/\s/g, ' ');
    expect(said).toMatch(/hard · 1,200 shares/);
    expect(said).toMatch(/30 to 58% over 250 days: rank 62%, higher than 70% of the time/);
    expect(said).toMatch(/SMH · 20 sessions\+8%\+11%-3%/);
    expect(said).toMatch(/nearest expiry Dec 24 · ±4%/);
    expect(said).toMatch(/after the report Feb 26 · ±12%/);
    // An average the broker gave no bars for is left out, not written as zero.
    expect(said).toMatch(/VIX 15\.4 · SPX 7,000 · SMA50 6,900$/);

    rerender(<ContextMenu symbol="AIR" />);
    expect((await screen.findByRole('button', { name: 'Market context of AIR' })).textContent).toBe('Context');
    expect(container.textContent).not.toMatch(/Volatility|Relative strength|Regime|straddle/);
    // None: nothing in the bar, and nothing left of the stock before.
    rerender(<ContextMenu symbol="BTC" />);
    await waitFor(() => expect(container.textContent).toBe(''));
  });
});
