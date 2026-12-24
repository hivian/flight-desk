// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { LabProof, LabProposal, LabRun, LabStrategy } from '../../../shared/lab.ts';
import { ProofBlock, RulesCard } from './LabStrategy.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const engine = (proof: LabProof | null, proposals: LabProposal[] = []) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => (url.endsWith('/proof') ? json(proof) : url.startsWith(`${API.lab}/proposals`) ? json(proposals) : json({ error: url }))),
  );

const RUN = {
  id: 'run-1', name: 'Research 2015', createdAt: 1, capital: 10_000, baseCurrency: 'EUR', fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, startTime: Date.UTC(2015, 0, 2), endTime: Date.UTC(2020, 0, 2), clock: Date.UTC(2018, 5, 1), status: 'paused', turns: 90, maxTurns: 300,
  limits: { nearRatio: 0.9, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } },
  strategyVersion: 3, cash: 8000, nav: 10_800, turnOpenedAt: null, notice: null, blind: false, source: null, holdout: false, benchmark: 'SPY', benchmarkNav: 10_500, barSource: 'ibkr', companyEvents: true,
} satisfies LabRun;
const RECORD = { version: 3, writtenAt: Date.UTC(2017, 2, 6), closed: 41, maxDrawdownPct: 7.4 };
const proposal = (id: string, status: LabProposal['status']): LabProposal => ({ id, runId: 'run-h', runName: 'Validation', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 100, stop: 95, target: 115, riskPct: 0.5, thesis: 't', invalidation: 'i', setup: 'Pullback', at: 1, status });

describe('the strategy rules', () => {
  afterEach(cleanup);

  it('shows the rules of a version setup by setup, a field left out said so', () => {
    const strategy: LabStrategy = {
      version: 2, writtenAt: 1, body: 'note', reason: 'r',
      rules: [{ setup: 'Pullback', timeframe: '1D', universe: 'SBF 120, volume > 1 M€', entry: 'Limit buy on the return to the 20-day average', stop: 'Below the last low', exit: '2R target', size: '0.5% of the NAV' }],
    };
    render(<RulesCard strategy={strategy} />);
    const card = screen.getByRole('region', { name: 'Rules of v2' });
    expect(within(card).getByText('Pullback')).toBeTruthy();
    expect(within(card).getByText('Entry trigger').nextElementSibling!.textContent).toBe('Limit buy on the return to the 20-day average');
    expect(within(card).getByText('What voids the setup').nextElementSibling!.textContent).toBe('— not given');
  });

  it('sends a version written before the rules existed to its note, never guessing them', () => {
    render(<RulesCard strategy={{ version: 1, writtenAt: 1, body: '## Setup\nBuy on a pullback.', reason: 'r' }} />);
    const card = screen.getByRole('region', { name: 'Rules of v1' });
    expect(card.textContent).toBe('Rules · v1Rules not structured: see the note.');
  });
});

describe('the proof status', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('counts a research version towards nothing until its holdout is played', async () => {
    engine({ record: RECORD, holdout: null });
    render(<ProofBlock base={`${API.lab}/runs/run-1`} revision={null} run={RUN} />);
    const research = (await screen.findByText('Research')).closest('li')!;
    expect(research.textContent).toMatch(/v3 written on Mar 6, 2017.*41 trades.*drawdown 7\.4% at worst/);
    expect((await screen.findByText('Out-of-sample validation')).closest('li')!.textContent).toMatch(/Not played\. It is played in a run that starts on Jan 1, 2023 or later/);
    const proposals = screen.getByText('Proposals for the paper account').closest('li')!;
    expect(proposals.textContent).toContain('At least 60 closed trades, drawdown 10% at most');
    expect(proposals.textContent).toContain('— / 60');
    expect(proposals.textContent).toContain('Counted on the validation only: not before it is played.');
    expect(within(proposals).queryByRole('link')).toBeNull();
  });

  it('shows a played holdout against the thresholds and, once past them, links to the proposals waiting', async () => {
    const holdout = { runId: 'run-h', name: 'Validation', status: 'done' as const, self: false, returnPct: 8.2, benchmarkPct: 5.1, record: { ...RECORD, closed: 64, maxDrawdownPct: 6.2 } };
    engine({ record: RECORD, holdout }, [proposal('p1', 'proposed'), proposal('p2', 'proposed'), proposal('p3', 'opened')]);
    render(<ProofBlock base={`${API.lab}/runs/run-1`} revision={null} run={RUN} />);
    expect((await screen.findByText('Out-of-sample validation')).closest('li')!.textContent).toMatch(/Played by the run “Validation”\.Run done · \+8\.2% against \+5\.1% for the benchmark/);
    const proposals = screen.getByText('Proposals for the paper account').closest('li')!;
    expect(within(proposals).getByRole('meter', { name: 'Trades closed in validation' }).getAttribute('aria-valuenow')).toBe('64');
    expect(proposals.textContent).toContain('64 / 60');
    expect(proposals.textContent).toContain('6.2% of 10% at most');
    expect(proposals.textContent).toContain('You open them from the ticket, with all its guards.');
    expect((await within(proposals).findByRole('link', { name: '2 proposals waiting' })).getAttribute('href')).toBe('#lab-proposals');
  });

  it('keeps proposals refused while the holdout, frozen, has not passed both thresholds', async () => {
    const run = { ...RUN, holdout: true, startTime: Date.UTC(2023, 0, 2) };
    const holdout = { runId: 'run-1', name: RUN.name, status: 'playing' as const, self: true, returnPct: -1.5, benchmarkPct: null, record: { ...RECORD, closed: 12, maxDrawdownPct: 11.3 } };
    engine({ record: RECORD, holdout });
    render(<ProofBlock base={`${API.lab}/runs/run-1`} revision={null} run={run} />);
    expect((await screen.findByText('Out-of-sample validation')).closest('li')!.textContent).toContain('This run plays it: strategy frozen, no new version, no backtest.');
    const proposals = screen.getByText('Proposals for the paper account').closest('li')!;
    expect(proposals.textContent).toContain('12 / 60');
    expect(proposals.textContent).toContain('11.3% of 10% at most');
    expect(proposals.textContent).toContain('the engine refuses any proposal');
  });

  it('shows a holdout played below the thresholds as played, not passed, its drawdown near the limit in warning', async () => {
    const holdout = { runId: 'run-h', name: 'Validation', status: 'done' as const, self: false, returnPct: -7.7, benchmarkPct: null, record: { ...RECORD, closed: 8, maxDrawdownPct: 9.3 } };
    engine({ record: RECORD, holdout });
    render(<ProofBlock base={`${API.lab}/runs/run-1`} revision={null} run={RUN} />);
    const stage = (await screen.findByText('Out-of-sample validation')).closest('li')!;
    expect(stage.textContent).not.toContain('✓');
    expect(stage.textContent).toMatch(/-7\.7%Paper account thresholds not reached: this version will propose nothing\. The next step goes back through research/);
    const proposals = screen.getByText('Proposals for the paper account').closest('li')!;
    expect(proposals.textContent).toContain('Closed to this version: the engine refuses any proposal from a validation below both thresholds.');
    const drawdown = within(proposals).getByRole('meter', { name: 'Drawdown in validation' });
    expect(drawdown.firstElementChild!.className).toContain('bg-warning');
  });
});
