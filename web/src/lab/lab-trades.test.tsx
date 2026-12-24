// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LabRun, LabTrade, LabTradePlan } from '../../../shared/lab.ts';
import { TradesBlock } from './LabTrades.tsx';

// The chart needs a canvas jsdom has not: it says which trade it was given.
vi.mock('./LabChart.tsx', () => ({ LabChart: ({ focus }: { focus?: LabTrade }) => <div data-testid="lab-chart">{focus?.id}</div> }));

const day = (d: number) => Date.UTC(2024, 2, d);
const RUN = {
  id: 'run-1', name: 'Rejeu', createdAt: 1, capital: 10_000, baseCurrency: 'EUR', fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, startTime: day(1), endTime: null, clock: day(28), status: 'paused', turns: 9, maxTurns: 300,
  limits: { nearRatio: 0.9, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } },
  strategyVersion: 2, cash: 8000, nav: 10_250, turnOpenedAt: null, notice: null, blind: false, source: null, holdout: false, benchmark: 'SPY', benchmarkNav: 10_100, barSource: 'ibkr', companyEvents: true,
} satisfies LabRun;
const sessions = (from: number, to: number) => Math.round((to - from) / 86_400_000);

const PLAN: LabTradePlan = {
  placedAt: day(4), orderType: 'LMT', entry: 100, reference: 100, qty: 20, stop: 95, stopSource: 'risk', target: 115, targetSource: 'order', riskAsked: 1, riskPct: 1, riskLimit: 1, nav: 10_000,
  thesis: 'Back to the 20-day average after a quiet pullback.', invalidation: 'Close below 95.', setup: 'Pullback', strategyVersion: 1,
};
const base: Pick<LabTrade, 'currency' | 'side' | 'qty' | 'entryPrice' | 'commissions' | 'decision' | 'review' | 'setup' | 'mistakes' | 'bracket' | 'closeTurn' | 'changesFrom'> = { currency: 'EUR', side: 'LONG', qty: 20, entryPrice: 100, commissions: 6, decision: null, review: null, setup: 'Pullback', mistakes: [], bracket: 'b1', closeTurn: null, changesFrom: null };
// Stopped out after its stop was trailed: the stop rebuilt from the measured risk, the move logged, a tick of slippage.
const STOPPED: LabTrade = {
  ...base, id: 't1', symbol: 'AIR', openedAt: day(5), closedAt: day(14), exitPrice: 103.9, pnl: 72, r: 0.72, plan: PLAN, exit: 'stop', risk: 100, slippage: 2, excursion: { bars: 8, adverse: 3, favourable: 9 },
  decision: { ...PLAN, stop: 95, target: 115, riskPct: 1, side: 'LONG', at: day(4) } as unknown as LabTrade['decision'],
  steps: [
    { kind: 'placed', at: day(4), orderType: 'LMT', price: 100, qty: 20, stop: 95, stopSource: 'risk', target: 115, targetSource: 'order' },
    { kind: 'fill', at: day(5), role: 'entry', close: false, orderType: 'LMT', orderPrice: 100, qty: 20, price: 100, commission: 3, slippage: 0, gap: false, partial: false, add: false },
    { kind: 'change', at: day(11), role: 'stop', change: 'price', before: 95, after: 104, rebuilt: false },
    { kind: 'fill', at: day(14), role: 'stop', close: false, orderType: 'STP', orderPrice: 104, qty: 20, price: 103.9, commission: 3, slippage: 0.1, gap: false, partial: false, add: false },
  ],
};
// Closed by Hermes, orders older than the change log: a move known only by its result, the turn he closed it in.
const CLOSED: LabTrade = {
  ...base, id: 't2', symbol: 'MC', openedAt: day(6), closedAt: day(20), entryPrice: 50, exitPrice: 53, pnl: 54, r: 1.1, risk: 40, slippage: 1, exit: 'closed', excursion: { bars: 10, adverse: 1, favourable: 4 }, changesFrom: day(18),
  plan: { ...PLAN, placedAt: day(5), entry: 50, reference: 50, stop: 48, stopSource: 'placed', target: 56, targetSource: 'placed' },
  closeTurn: { n: 7, summary: 'Momentum lost, out before the report.', notes: ['Closing MC: the breakout did not hold.'] },
  steps: [
    { kind: 'placed', at: day(5), orderType: 'LMT', price: 50, qty: 20, stop: 48, stopSource: 'placed', target: 56, targetSource: 'placed' },
    { kind: 'fill', at: day(6), role: 'entry', close: false, orderType: 'LMT', orderPrice: 50, qty: 20, price: 50, commission: 3, slippage: 0, gap: false, partial: false, add: false },
    { kind: 'change', at: null, role: 'stop', change: 'price', before: 48, after: 50, rebuilt: false },
    { kind: 'close', at: day(19) },
    { kind: 'fill', at: day(20), role: 'target', close: true, orderType: 'MKT', orderPrice: null, qty: 20, price: 53, commission: 3, slippage: 0.05, gap: false, partial: false, add: false },
  ],
};
// Its entry order is not in the ledger: every figure of the plan is missing, and said so.
const UNKNOWN: LabTrade = { ...base, id: 't3', symbol: 'OR', openedAt: day(22), closedAt: null, exitPrice: null, pnl: null, r: null, plan: null, steps: [], exit: 'open', risk: null, slippage: 0, excursion: null, bracket: null };

describe('the lab trades', () => {
  afterEach(cleanup);

  it('lists each trade with its initial stop, its risk and why it left, the rebuilt and the missing said as such', () => {
    render(<TradesBlock run={RUN} trades={[STOPPED, CLOSED, UNKNOWN]} sessions={sessions} />);
    for (const name of ['Initial stop', 'Risk', 'Reason']) expect(screen.getByRole('columnheader', { name })).toBeTruthy();
    const stopped = screen.getByRole('button', { name: 'AIR' }).closest('tr')!;
    expect(stopped.textContent).toMatch(/rebuilt95\.001%103\.90Stop/);
    expect(within(stopped).getByText('rebuilt').getAttribute('title')).toMatch(/before Dec 12, 2026.*risk the guard measured/);
    expect(within(screen.getByRole('button', { name: 'MC' }).closest('tr')!).queryByText('rebuilt')).toBeNull();
    expect(within(screen.getByRole('button', { name: 'MC' }).closest('tr')!).getByText('Closed').getAttribute('title')).toMatch(/Closed by Hermes: a market order he sent\./);
    const unknown = screen.getByRole('button', { name: 'OR' }).closest('tr')!;
    expect(within(unknown).getAllByTitle(/This trade’s entry order is not in the ledger: no plan, no thesis\./)).toHaveLength(2);
    expect(within(unknown).getByText('Opened')).toBeTruthy();
  });

  it('opens a trade in full: its plan and how its size follows from the risk, its management, its exit and its result', () => {
    render(<TradesBlock run={RUN} trades={[STOPPED, CLOSED, UNKNOWN]} sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: 'AIR' }));
    const dialog = screen.getByRole('dialog', { name: 'Trade AIR' });
    const text = dialog.textContent!;
    // The plan: the order, the stop rebuilt and why, the target, the risk in % and in money, the size worked out.
    expect(text).toContain('Limit 100.00');
    expect(text).toMatch(/Initial stop95\.00rebuilt5\.00 from the entry, 5%/);
    expect(text).toMatch(/Initial target115\.00rebuilt3\.0 R from the entry/);
    expect(text).toMatch(/1% of the NAV, that is €100/);
    expect(text).toMatch(/⌊ 1% × €10,000 ÷ 5\.00 ⌋ = 20/);
    expect(text).toContain('Back to the 20-day average after a quiet pullback.');
    expect(text).toContain('Close below 95.');
    // The management, dated: the trailed stop, then the stop hit with its tick of slippage.
    expect(text).toContain('Stop moved: 95.00 → 104.00');
    expect(text).toContain('Stopped out: sell 20 at 103.90');
    expect(text).toContain('slippage 0.10 per share');
    expect(text).toContain('Each move and each cancel by Hermes is kept with its session.');
    // The result: net of commissions, the slippage said to be in the prices, R and the excursions with how.
    expect(text).toMatch(/€6 of commissions deducted; €2 of slippage, already in the fill prices\./);
    expect(text).toMatch(/1 R = €100: from the average entry to the planned stop, for 20 shares\. R on the plan: price distance; result: net of commissions\./);
    expect(text).toMatch(/Worst: -0\.6 R · -3\.00 · -3%/);
    expect(text).toMatch(/Best: \+1\.8 R · 9\.00 · \+9%/);
    expect(text).toContain('A bar counts whole, before the fill as after: the order of prices within the day is not known.');

    fireEvent.click(within(dialog).getByRole('radio', { name: 'On its chart' }));
    expect(within(dialog).getByTestId('lab-chart').textContent).toBe('t1');
    expect(dialog.textContent).toContain('Hermes’ drawings tied to this trade were erased at its close');
  });

  it('shows a move it knows only by its result undated, and the note Hermes wrote in the turn he closed the trade', () => {
    render(<TradesBlock run={RUN} trades={[STOPPED, CLOSED, UNKNOWN]} sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chart of the MC trade' }));
    const dialog = screen.getByRole('dialog', { name: 'Trade MC' });
    expect(within(dialog).getByTestId('lab-chart').textContent).toBe('t2');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'The whole trade' }));
    const text = dialog.textContent!;
    expect(text).toMatch(/date unknownStop moved: 48\.00 → 50\.00Date not recorded/);
    expect(text).toMatch(/This trade’s order changes are kept only since Mar 18, 2024/);
    expect(text).toContain('Hermes asks for a market close, at the next open');
    expect(text).toContain('Close filled at the open: sell 20 at 53.00');
    expect(text).toContain('Written by Hermes at turn 7, the one where he sent the close:');
    expect(text).toContain('Momentum lost, out before the report.');
    expect(text).toContain('the breakout did not hold');
    expect(text).not.toContain('rebuilt');
  });

  it('says what it cannot know of a trade whose entry order is missing, never an estimate', () => {
    render(<TradesBlock run={RUN} trades={[UNKNOWN]} sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: 'OR' }));
    const text = screen.getByRole('dialog', { name: 'Trade OR' }).textContent!;
    expect(text).toContain('This trade’s entry order is not in the ledger: no plan, no thesis.');
    expect(text).toContain('No bar of the run between the entry and the exit, or an unknown entry.');
    expect(text).toContain('No known planned stop, no R.');
    expect(text).toContain('Run clock: position still open.');
  });
});
