// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { HarvestStatus, LabEquityPoint, LabRun, LabState, LabTrade } from '../../../shared/lab.ts';
import { BLIND_SHIFT_MS, blindSource } from '../../../shared/lab-universe.ts';
import { LabView } from './LabView.tsx';

// The chart needs a canvas jsdom has not: the lab chart is left out of these tests.
vi.mock('./LabChart.tsx', () => ({ LabChart: () => <div data-testid="lab-chart" /> }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Route = (url: string, init?: RequestInit) => Response | undefined;
const engine = (...routes: Route[]) => {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      for (const route of routes) {
        const answer = route(url, init);
        if (answer) return answer;
      }
      return json({ error: `no answer for ${url}` }, 404);
    }),
  );
  return asked;
};

const HARVEST: HarvestStatus = { running: false, done: 2, total: 40, current: null, failed: [{ symbol: 'MC', error: 'not found' }], source: 'ibkr', sources: ['ibkr'] };
const RUN: LabRun = {
  id: 'run-1',
  name: 'Trial',
  createdAt: 1,
  capital: 10_000,
  baseCurrency: 'EUR',
  fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 },
  startTime: Date.UTC(2020, 0, 2),
  endTime: null,
  clock: Date.UTC(2020, 0, 10),
  status: 'paused',
  turns: 3,
  maxTurns: 300,
  limits: { nearRatio: 0.9, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } },
  strategyVersion: 1,
  cash: 8000,
  nav: 10_250,
  turnOpenedAt: null,
  notice: null,
  blind: false,
  source: null,
  holdout: false,
  benchmark: 'SPY',
  benchmarkNav: 10_100,
  barSource: 'ibkr',
  companyEvents: false,
};
const STATE: LabState = { run: RUN, positions: [{ symbol: 'AIR', currency: 'EUR', qty: 20, avgCost: 100, marketPrice: 112.5 }], orders: [], events: [{ at: RUN.clock, kind: 'fill', symbol: 'AIR', text: 'AIR entry filled: BUY 20 at 100.' }], strategy: null, turn: null, reviewDue: false };

describe('the lab view', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the harvest, starts it, and creates a run with its limits', async () => {
    let runs: LabRun[] = [];
    const asked = engine(
      (url) => (url === `${API.lab}/harvest` ? json(HARVEST) : undefined),
      (url, init) => {
        if (url !== `${API.lab}/runs`) return undefined;
        if (init?.method === 'POST') {
          runs = [RUN];
          return json(RUN, 201);
        }
        return json(runs);
      },
      (url) => (url === `${API.lab}/runs/run-1` ? json(STATE) : undefined),
      (url) => (url.endsWith('/proof') ? json(null) : undefined),
      (url) => (url.startsWith(`${API.lab}/runs/run-1/`) ? json([]) : undefined),
      (url) => (url === `${API.lab}/symbols` ? json([]) : undefined),
      (url) => (url.startsWith(`${API.lab}/proposals`) ? json([]) : undefined),
      (url) => (url.endsWith('/api/prefs/lab-turn-cost') ? json(0.6) : undefined),
    );
    render(<LabView onProposal={vi.fn()} />);
    expect(await screen.findByText(/2 stocks of 40 harvested/)).toBeTruthy();
    expect(screen.getByText(/Refused: MC/)).toBeTruthy();
    expect(screen.getByText(/Bars: IBKR \(TRADES bars, split-adjusted\)\./)).toBeTruthy();
    // Without Alpaca's keys, nothing to harvest again.
    expect(screen.queryByRole('button', { name: 'Harvest again from Alpaca' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Harvest the history' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/harvest`));

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Trial' } });
    fireEvent.change(screen.getByLabelText(/Risk on this trade/), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create the run' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/runs`));
    const sent = JSON.parse((vi.mocked(fetch).mock.calls.find(([url, init]) => url === `${API.lab}/runs` && init?.method === 'POST')![1] as RequestInit).body as string) as { name: string; capital: number; limits: { TRADE_RISK_PCT: number } };
    expect(sent).toMatchObject({ name: 'Trial', capital: 10_000, baseCurrency: 'USD', maxTurns: 300, startDay: '2020-01-02', limits: { TRADE_RISK_PCT: 0.5, POSITION_PCT: 20 } });

    // The run opens: its status, its clock, its figures, Hermes' events, and its controls.
    expect(await screen.findByRole('radio', { name: /Trial · Paused/ })).toBeTruthy();
    expect(await screen.findByText(/Clock at Jan 10, 2020, turn 3 of 300/)).toBeTruthy();
    expect(screen.getByText(/Bars played: IBKR/)).toBeTruthy();
    // Made before the companies' events were harvested: it says it plays without them.
    expect(screen.getByText(/No dividends and no earnings blackout: run created before they were harvested\./)).toBeTruthy();
    expect(screen.getByText(/AIR entry filled: BUY 20 at 100\./)).toBeTruthy();
    expect(screen.getByText(/Position AIR: 20 at 100\.00, last 112\.50/)).toBeTruthy();
    expect(screen.getByTestId('lab-chart')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'One turn' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/runs/run-1/step`));
  });

  it('shows a blind run on the real calendar, with how long each trade lasted and how often Hermes was woken', async () => {
    const day = (d: number) => Date.UTC(2020, 0, d);
    const shift = (at: number) => at + BLIND_SHIFT_MS;
    // Hermes' calendar: the same sessions 56 years on.
    const blind: LabRun = { ...RUN, id: 'run-2', name: 'Blind', blind: true, startTime: shift(day(2)), clock: shift(day(10)), turns: 2, benchmark: 'MARCHE' };
    const sessions = [2, 3, 6, 7, 8, 9, 10];
    const equityOf = (run: LabRun): LabEquityPoint[] => sessions.map((d) => ({ time: run.blind ? shift(day(d)) : day(d), nav: 10_000, cash: 10_000 }));
    const trade = (id: string, symbol: string, openedAt: number, closedAt: number | null): LabTrade => ({
      id, symbol, currency: 'USD', side: 'LONG', openedAt, closedAt, qty: 10, entryPrice: 100, exitPrice: closedAt === null ? null : 104, pnl: closedAt === null ? null : 39, commissions: 1, r: closedAt === null ? null : 1.3, decision: null, review: null, setup: null, mistakes: [],
      bracket: null, plan: null, steps: [], exit: closedAt === null ? 'open' : 'target', closeTurn: null, risk: null, slippage: 0, excursion: null, changesFrom: null,
    });
    const trades = [trade('t1', 'T01', shift(day(3)), shift(day(8))), trade('t2', 'T02', shift(day(9)), null)];
    const state: LabState = { ...STATE, run: blind, positions: [], events: [{ at: shift(day(10)), kind: 'fill', symbol: 'T02', text: 'T02 entry filled.' }] };
    engine(
      (url) => (url === `${API.lab}/harvest` ? json(HARVEST) : undefined),
      (url) => (url === `${API.lab}/runs` ? json([blind, RUN]) : undefined),
      (url) => (url === `${API.lab}/runs/run-2` ? json(state) : undefined),
      (url) => (url === `${API.lab}/runs/run-2/trades` ? json(trades) : undefined),
      (url) => (url.endsWith('/proof') ? json(null) : undefined),
      (url) => (url.endsWith('/equity') ? json(equityOf(url.includes('run-2') ? blind : RUN)) : undefined),
      (url) => (url.startsWith(`${API.lab}/runs/`) ? json([]) : undefined),
      (url) => (url === `${API.lab}/symbols` ? json([]) : undefined),
      (url) => (url.startsWith(`${API.lab}/proposals`) ? json([]) : undefined),
      (url) => (url.endsWith('/api/prefs/lab-turn-cost') ? json(0.6) : undefined),
    );
    render(<LabView onProposal={vi.fn()} />);
    expect(await screen.findByRole('radio', { name: /Blind · Paused · Jan 10, 2020/ })).toBeTruthy();
    expect(await screen.findByText(/Clock at Jan 10, 2020, turn 2 of 300/)).toBeTruthy();
    expect(screen.getByText(/Jan 10, 2020: T02 entry filled\./)).toBeTruthy();
    // What the lab trades, and six sessions from the start to the clock over two turns.
    expect((await screen.findByText(/On average, 3 sessions per turn\./)).parentElement!.textContent).toMatch(/^Timeframe: the daily bar \(1D\)/);

    // The trades on their real days, each with the sessions it was held: the open one up to the clock.
    const closed = (await screen.findByRole('cell', { name: `T01 (${blindSource('T01')})` })).closest('tr')!;
    await waitFor(() => expect(closed.textContent).toContain('3 sessions'));
    expect(closed.textContent).toContain('Jan 3, 2020');
    const open = screen.getByRole('cell', { name: `T02 (${blindSource('T02')})` }).closest('tr')!;
    expect(open.textContent).toContain('Jan 9, 2020');
    expect(open.textContent).toContain('1 session');
    expect(screen.getByText('Average trade length').parentElement!.textContent).toMatch(/3 sessions.*median 3/);
    // The run's own prices, rescaled, said as such beside the real names.
    expect(screen.getByRole('columnheader', { name: 'Entry (run price)' })).toBeTruthy();
    expect(screen.getByText(/The prices stay the run’s, brought to 100 at the start: not the real quotes\./)).toBeTruthy();

    // The compare table: both runs on the real calendar, the blind one shifted back, the other left as it is.
    const compare = (await screen.findByRole('columnheader', { name: 'Average duration' })).closest('table')!;
    await waitFor(() => expect(within(compare).getAllByText('Jan 2, 2020 → Jan 10, 2020')).toHaveLength(2));
    expect(within(compare).getByText('Blind').closest('tr')!.textContent).toContain('3 sessions');
    expect(screen.getByText(/Blind run: this page shows the real dates, and the real stock in brackets, for you alone; Hermes sees aliases and dates moved 56 years on\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/20[78]\d/);
  });

  it('at its cap, keeps Play and One turn off and raises the cap right there', async () => {
    const capped: LabRun = { ...RUN, turns: 150, maxTurns: 150, notice: 'Cap of 150 turns reached: raise it to go on.' };
    const sent: unknown[] = [];
    engine(
      (url) => (url === `${API.lab}/harvest` ? json(HARVEST) : undefined),
      (url) => (url === `${API.lab}/runs` ? json([capped]) : undefined),
      (url, init) => {
        if (url !== `${API.lab}/runs/run-1`) return undefined;
        if (init?.method === 'PATCH') {
          sent.push(JSON.parse(init.body as string));
          return json({ ...capped, maxTurns: 300 });
        }
        return json({ ...STATE, run: capped });
      },
      (url) => (url.endsWith('/proof') ? json(null) : undefined),
      (url) => (url.startsWith(`${API.lab}/runs/`) ? json([]) : undefined),
      (url) => (url === `${API.lab}/symbols` ? json([]) : undefined),
      (url) => (url.startsWith(`${API.lab}/proposals`) ? json([]) : undefined),
      (url) => (url.endsWith('/api/prefs/lab-turn-cost') ? json(0.6) : undefined),
    );
    render(<LabView onProposal={vi.fn()} />);
    const play = await screen.findByRole('button', { name: 'Play' });
    expect((play as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'One turn' }) as HTMLButtonElement).disabled).toBe(true);
    const raise = screen.getByRole('button', { name: 'Raise the cap' }) as HTMLButtonElement;
    expect(raise.disabled).toBe(true);
    const field = raise.parentElement!.querySelector('input')!;
    fireEvent.change(field, { target: { value: '300' } });
    expect(raise.disabled).toBe(false);
    fireEvent.click(raise);
    await waitFor(() => expect(sent).toEqual([{ maxTurns: 300 }]));
  });

  it('offers to harvest again from Alpaca, said and confirmed first', async () => {
    const asked = engine(
      (url) => (url === `${API.lab}/harvest` ? json({ ...HARVEST, source: 'alpaca' }) : undefined),
      (url) => (url === `${API.lab}/runs` ? json([]) : undefined),
      (url) => (url === `${API.lab}/symbols` ? json([]) : undefined),
      (url) => (url.startsWith(`${API.lab}/proposals`) ? json([]) : undefined),
      (url) => (url.endsWith('/api/prefs/lab-turn-cost') ? json(0.6) : undefined),
    );
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    render(<LabView onProposal={vi.fn()} />);
    expect(await screen.findByText(/The real daily bars of .* US stocks since .*, read once from Alpaca, without the gateway\./)).toBeTruthy();
    const again = screen.getByRole('button', { name: 'Harvest again from Alpaca' });
    fireEvent.click(again);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/keeps the bars it was created on.*Merck/));
    expect(asked).not.toContain(`POST ${API.lab}/harvest`);
    confirm.mockReturnValue(true);
    fireEvent.click(again);
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/harvest`));
    const sent = vi.mocked(fetch).mock.calls.find(([url, init]) => url === `${API.lab}/harvest` && init?.method === 'POST')![1] as RequestInit;
    expect(JSON.parse(sent.body as string)).toEqual({ replace: true });
  });
});
