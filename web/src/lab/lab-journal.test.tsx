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
  { n: 2, clockStart: day(1), clockEnd: day(6), wake: { bars: 5 }, events: [{ at: day(3), kind: 'fill', symbol: 'DIS', text: 'Stop DIS exécuté.' }], summary: 'Rien de neuf.', openedAt: 2_000, endedAt: 2_100 },
  { n: 1, clockStart: day(0), clockEnd: day(1), wake: { onFill: true }, events: [], summary: 'Stratégie v1 écrite.', openedAt: 1_000, endedAt: 1_100 },
] as LabTurn[];
// A note is dated by the run's clock, which stands still through the turn it is written in.
const TURN_NOTES: LabNote[] = [
  { id: 'n2', writtenAt: day(1), kind: 'turn', body: 'Tour 2 : attente.' },
  { id: 'n1', writtenAt: day(0), kind: 'turn', body: 'Tour 1 : DIS et AVGO posés.' },
];
const STRATEGIES: LabStrategy[] = [
  { version: 2, writtenAt: day(1), body: 'Longs seulement, stops plus larges.', reason: 'Deux stops trop serrés' },
  { version: 1, writtenAt: day(0), body: 'Longs seulement.', reason: 'Premier tour' },
];
const REVIEWS: LabNote[] = [{ id: 'r1', writtenAt: day(1), kind: 'review', body: 'Les stops à 1 ATR sautent.' }];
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
    render(<LabJournal base={base} revision="r" run={RUN} sessions={sessionCounter(EQUITY)} turnCost={0.45} controls={<span>réglages</span>} limits="limites" />);
    // The turns first, the latest open on its note and what its wake ran through, with the sessions it covered.
    expect(await screen.findByText('Tour 2 : attente.')).toBeTruthy();
    expect(screen.getByText(/3 janv\. 2020 → 8 janv\. 2020/)).toBeTruthy();
    expect(screen.getByText('· 5 séances')).toBeTruthy();
    expect(screen.getByText('· 1 séance')).toBeTruthy();
    expect(screen.getByText(/Stop DIS exécuté\./)).toBeTruthy();
    expect(screen.getByText('Tour 1 : DIS et AVGO posés.').closest('details')!.open).toBe(false);
    expect(screen.queryByText('Les stops à 1 ATR sautent.')).toBeNull();
    // The strategy in force, the version before folded but there.
    fireEvent.click(screen.getByRole('radio', { name: 'Stratégie · v2' }));
    expect(screen.getByText('Longs seulement, stops plus larges.')).toBeTruthy();
    expect(screen.getByText('Longs seulement.').closest('details')!.open).toBe(false);
    // The reviews and lessons alone, none of the turns' notes.
    fireEvent.click(await screen.findByRole('radio', { name: 'Revues et leçons · 1' }));
    expect(screen.getByText('Les stops à 1 ATR sautent.')).toBeTruthy();
    expect(screen.queryByText('Tour 2 : attente.')).toBeNull();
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
    expect(await screen.findByText('Tour 2 : attente.')).toBeTruthy();
    expect(screen.getByText(/3 janv\. 2020 → 8 janv\. 2020/)).toBeTruthy();
    expect(screen.getByText('· 5 séances')).toBeTruthy();
    expect(screen.getByText(/5 janv\. 2020 : Stop DIS exécuté\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/207\d/);
    fireEvent.click(screen.getByRole('radio', { name: 'Stratégie · v2' }));
    expect(screen.getByText(/v2, en vigueur/).parentElement!.textContent).toMatch(/3 janv\. 2020 — Deux stops trop serrés/);
    fireEvent.click(await screen.findByRole('radio', { name: 'Revues et leçons · 1' }));
    expect(screen.getByText('Revue').parentElement!.textContent).toMatch(/3 janv\. 2020/);
  });
});
