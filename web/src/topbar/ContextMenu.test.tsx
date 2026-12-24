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
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('NVDA') ? answer(NVDA) : url.endsWith('AIR') ? answer({ ...NVDA, symbol: 'AIR', shortable: { level: null, shares: null }, impliedVolatility: null, relativeStrength: [], impliedMove: [], regime: { vix: null, spx: null } }) : answer({ error: 'Aucun contexte.' }, 404))));
    const { rerender, container } = render(<ContextMenu symbol="NVDA" />);
    const button = await screen.findByRole('button', { name: 'Contexte de marché de NVDA' });
    expect(button.textContent!.replace(/\s/g, ' ')).toMatch(/^IV 42 % · RS \+6 %$/);
    const said = container.textContent!.replace(/\s/g, ' ');
    expect(said).toMatch(/difficile · 1 200 actions/);
    expect(said).toMatch(/de 30 à 58 % sur 250 jours : rang 62 %, plus haute que 70 % du temps/);
    expect(said).toMatch(/SMH · 20 séances\+8 %\+11 %-3 %/);
    expect(said).toMatch(/prochaine échéance 24 déc\. · ±4 %/);
    expect(said).toMatch(/après les résultats 26 févr\. · ±12 %/);
    // An average the broker gave no bars for is left out, not written as zero.
    expect(said).toMatch(/VIX 15,4 · SPX 7 000 · MM50 6 900$/);

    rerender(<ContextMenu symbol="AIR" />);
    expect((await screen.findByRole('button', { name: 'Contexte de marché de AIR' })).textContent).toBe('Contexte');
    expect(container.textContent).not.toMatch(/Volatilité|Force relative|Régime|straddle/);
    // None: nothing in the bar, and nothing left of the stock before.
    rerender(<ContextMenu symbol="BTC" />);
    await waitFor(() => expect(container.textContent).toBe(''));
  });
});
