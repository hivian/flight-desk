// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IBKR_SETTINGS_BLOCK, OPEN_SETTINGS } from '../shell/open-settings.ts';
import { API } from '../../../shared/api.ts';
import type { AccountHistory, TradeSummary } from '../../../shared/schemas.ts';
import { PerformanceView } from './PerformanceView.tsx';

const NOW = Date.parse('2026-12-18T17:00:00Z');
const DAY = 86_400_000;
let id = 0;
const trade = (symbol: string, daysAgo: number, pnl: number, r: number | null, more: Partial<TradeSummary> = {}): TradeSummary => ({
  id: `t${++id}`, symbol, currency: 'EUR', side: 'LONG', openedAt: NOW - (daysAgo + 1) * DAY, closedAt: NOW - daysAgo * DAY, qty: 10, entryPrice: 100, exitPrice: 101,
  pnl, commissions: 1, r, decision: null, review: null, setup: null, mistakes: [], ...more,
});
const TRADES = [trade('AIR', 2, 300, 2), trade('AIR', 4, -100, -1), trade('MC', 60, 50, null)];

let answers: Record<string, unknown>;
beforeEach(() => {
  // The clock alone is set: the window's thirty days are counted from it.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  answers = { [API.trades]: TRADES };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url in answers ? new Response(JSON.stringify(answers[url]), { headers: { 'content-type': 'application/json' } }) : new Response('{"error":"absent"}', { status: 404 }))));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const text = (node: Element | null | undefined) => (node?.textContent ?? '').replace(/\s/g, ' ');
// The block of a figure: its name, its value, what it counts.
const figure = (label: string) => text(screen.getAllByText(label)[0]!.parentElement);
const open = async () => {
  await act(async () => void render(<PerformanceView baseCurrency="EUR" account={null} />));
};

describe('the performance of the trades', () => {
  it('says the result, the rate and the R of the trades, those without a stop left out of the R', async () => {
    await open();
    expect(figure('Net result')).toMatch(/\+€250/);
    expect(figure('Net result')).toContain('3 trades');
    expect(figure('Win rate')).toMatch(/67%.*2 winners, 1 loser/);
    expect(figure('Profit factor')).toContain('3.5');
    expect(figure('Expectancy')).toMatch(/0\.5.*over 2 trades with a planned stop/);
    // No capital known: a dash and why, never a made-up ratio.
    expect(figure('Sharpe')).toBe('Sharpe—Equity unknown');
    expect(text(screen.getByText('Best').parentElement)).toContain('AIR');
    expect(text(screen.getByText('Worst').parentElement)).toContain('MC');
    // No Flex history: neither the account's block nor its curve is offered.
    expect(screen.queryByText('Real return')).toBeNull();
    expect(within(screen.getByRole('radiogroup', { name: 'Curve' })).queryByRole('radio', { name: 'Account' })).toBeNull();
  });

  it('narrows to a window and to a stock, and says so when nothing is left', async () => {
    await open();
    fireEvent.click(screen.getByRole('radio', { name: '30 d' }));
    expect(figure('Net result')).toMatch(/\+€200.*2 trades/);
    fireEvent.change(screen.getByLabelText('Symbol'), { target: { value: 'MC' } });
    expect(screen.getByText('No trade closed over this period. Widen the period or pick another symbol.')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(figure('Net result')).toMatch(/\+€50.*1 trade/);
    expect(figure('Expectancy')).toContain('No trade with a planned stop');
  });

  it('measures on the account’s value once the statements give it, deposits apart', async () => {
    // 10 000, then +5 % with 1 000 paid in: 11 500, of which 500 earned.
    const day = (daysAgo: number, nav: number, flows = 0) => ({ day: new Date(NOW - daysAgo * DAY).toISOString().slice(0, 10), nav, flows, other: 0 });
    answers[API.accountHistory] = { days: [day(6, 10_000), day(4, 10_000), day(2, 11_500, 1_000)], flex: {} } as unknown as AccountHistory;
    await open();
    expect(figure('Account value')).toMatch(/11,500/);
    expect(figure('Deposits and withdrawals')).toMatch(/\+€1,000/);
    expect(figure('Real return')).toMatch(/\+(5|4\.\d+)%/);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Curve' })).getByRole('radio', { name: 'Account' }));
    expect(screen.getByRole('radio', { name: 'Account' }).getAttribute('aria-checked')).toBe('true');
  });

  it('says until when the account’s report goes when IBKR refuses it, and opens its settings', async () => {
    answers[API.accountHistory] = { days: [{ day: '2026-12-18', nav: 10_000, flows: 0, other: 0 }], flex: { error: 'Your Flex token has expired.' } } as unknown as AccountHistory;
    const opened = vi.fn();
    window.addEventListener(OPEN_SETTINGS, opened);
    await open();
    expect(text(await screen.findByRole('status'))).toMatch(/^Account history stops on December 18\. Your Flex token has expired\./);
    fireEvent.click(screen.getByRole('button', { name: 'Open the settings' }));
    expect((opened.mock.calls[0]![0] as CustomEvent).detail).toBe(IBKR_SETTINGS_BLOCK);
    window.removeEventListener(OPEN_SETTINGS, opened);
  });

  it('says why when the trades cannot be read', async () => {
    delete answers[API.trades];
    await open();
    expect(screen.getAllByText(/Trades not loaded: absent/).length).toBeGreaterThan(0);
  });
});
