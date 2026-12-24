// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LabEquityPoint, LabNote, LabRun, LabStrategy, LabTurn } from '../../../shared/lab.ts';
import { BLIND_SHIFT_MS } from '../../../shared/lab-universe.ts';
import { LabJournal, notesOfTurn } from './LabJournal.tsx';
import { sessionCounter } from './sessions.ts';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const RUN = { id: 'run-1', turns: 2, maxTurns: 300, strategyVersion: 2 } as LabRun;
const base = '/api/lab/runs/run-1';
const day = (n: number) => Date.UTC(2020, 0, 2 + n);
const TURNS: LabTurn[] = [
  { n: 2, clockStart: day(1), clockEnd: day(6), wake: { bars: 5 }, events: [{ at: day(3), kind: 'fill', symbol: 'DIS', text: 'DIS stop filled.' }], summary: 'Nothing new.', openedAt: 2_000, endedAt: 2_100 },
  { n: 1, clockStart: day(0), clockEnd: day(1), wake: { onFill: true }, events: [], summary: 'Strategy v1 written.', openedAt: 1_000, endedAt: 1_100 },
] as LabTurn[];
// A note is dated by the run's clock, which stands still through the turn it is written in.
const TURN_NOTES: LabNote[] = [
  { id: 'n2', writtenAt: day(1), kind: 'turn', body: 'Turn 2: waiting.' },
  { id: 'n1', writtenAt: day(0), kind: 'turn', body: 'Turn 1: DIS and AVGO placed.' },
];
const STRATEGIES: LabStrategy[] = [
  { version: 2, writtenAt: day(1), body: 'Longs only, wider stops.', reason: 'Two stops too tight' },
  { version: 1, writtenAt: day(0), body: 'Longs only.', reason: 'First turn' },
];
const REVIEWS: LabNote[] = [{ id: 'r1', writtenAt: day(1), kind: 'review', body: 'The 1 ATR stops get hit.' }];
// A point at each bar's close: the run's sessions.
const EQUITY: LabEquityPoint[] = [0, 1, 2, 3, 4, 5, 6].map((n) => ({ time: day(n), nav: 10_000, cash: 10_000 }));

describe('LabJournal', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('gives a turn the notes written at its clock', () => {
    expect(notesOfTurn(TURNS[0]!, TURN_NOTES).map((n) => n.id)).toEqual(['n2']);
    expect(notesOfTurn(TURNS[1]!, TURN_NOTES).map((n) => n.id)).toEqual(['n1']);
  });

  it('sorts the journal into turns with their notes, the strategy with its versions, and the reviews apart', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(url);
        if (url.startsWith(`${base}/turns`)) return json(TURNS);
        if (url.startsWith(`${base}/notes?kind=turn`)) return json(TURN_NOTES);
        if (url.startsWith(`${base}/notes?kind=review,lesson`)) return json(REVIEWS);
        if (url === `${base}/strategy`) return json(STRATEGIES);
        return json([]);
      }),
    );
    render(<LabJournal base={base} revision="r" run={RUN} sessions={sessionCounter(EQUITY)} turnCost={0.45} controls={<span>settings</span>} limits="limits" />);
    // The turns first, the latest open on its note and what its wake ran through, with the sessions it covered.
    expect(await screen.findByText('Turn 2: waiting.')).toBeTruthy();
    expect(screen.getByText(/Jan 3, 2020 → Jan 8, 2020/)).toBeTruthy();
    expect(screen.getByText('· 5 sessions')).toBeTruthy();
    expect(screen.getByText('· 1 session')).toBeTruthy();
    expect(screen.getByText(/DIS stop filled\./)).toBeTruthy();
    expect(screen.getByText('Turn 1: DIS and AVGO placed.').closest('details')!.open).toBe(false);
    expect(screen.queryByText('The 1 ATR stops get hit.')).toBeNull();
    // The strategy in force, the version before folded but there.
    fireEvent.click(screen.getByRole('radio', { name: 'Strategy · v2' }));
    expect(screen.getByText('Longs only, wider stops.')).toBeTruthy();
    expect(screen.getByText('Longs only.').closest('details')!.open).toBe(false);
    // The reviews and lessons alone, none of the turns' notes.
    fireEvent.click(await screen.findByRole('radio', { name: 'Reviews and lessons · 1' }));
    expect(screen.getByText('The 1 ATR stops get hit.')).toBeTruthy();
    expect(screen.queryByText('Turn 2: waiting.')).toBeNull();
    expect(asked.some((url) => url.includes('kind=review,lesson'))).toBe(true);
  });

  it('dates a blind run on the real calendar, as Hermes never sees it', async () => {
    const shift = (at: number) => at + BLIND_SHIFT_MS;
    const blindTurns = TURNS.map((turn) => ({ ...turn, clockStart: shift(turn.clockStart), clockEnd: shift(turn.clockEnd!), events: turn.events.map((e) => ({ ...e, at: shift(e.at) })) }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith(`${base}/turns`)) return json(blindTurns);
        if (url.startsWith(`${base}/notes?kind=turn`)) return json(TURN_NOTES.map((n) => ({ ...n, writtenAt: shift(n.writtenAt) })));
        if (url.startsWith(`${base}/notes?kind=review,lesson`)) return json(REVIEWS.map((n) => ({ ...n, writtenAt: shift(n.writtenAt) })));
        if (url === `${base}/strategy`) return json(STRATEGIES.map((s) => ({ ...s, writtenAt: shift(s.writtenAt) })));
        return json([]);
      }),
    );
    const equity = EQUITY.map((point) => ({ ...point, time: shift(point.time) }));
    render(<LabJournal base={base} revision="r" run={{ ...RUN, blind: true }} sessions={sessionCounter(equity)} turnCost={0.45} controls={null} limits="" />);
    expect(await screen.findByText('Turn 2: waiting.')).toBeTruthy();
    expect(screen.getByText(/Jan 3, 2020 → Jan 8, 2020/)).toBeTruthy();
    expect(screen.getByText('· 5 sessions')).toBeTruthy();
    expect(screen.getByText(/Jan 5, 2020: DIS stop filled\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/207\d/);
    fireEvent.click(screen.getByRole('radio', { name: 'Strategy · v2' }));
    expect(screen.getByText(/v2, in force/).parentElement!.textContent).toMatch(/Jan 3, 2020 — Two stops too tight/);
    fireEvent.click(await screen.findByRole('radio', { name: 'Reviews and lessons · 1' }));
    expect(screen.getByText('Review').parentElement!.textContent).toMatch(/Jan 3, 2020/);
  });
});
