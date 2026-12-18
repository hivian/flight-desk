// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LabNote, LabRun, LabStrategy, LabTurn } from '../../../shared/lab.ts';
import { LabJournal, notesOfTurn } from './LabJournal.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const RUN = { id: 'run-1', turns: 2, maxTurns: 300, strategyVersion: 2 } as LabRun;
const base = '/api/lab/runs/run-1';
const day = (n: number) => Date.UTC(2020, 0, 2 + n);
const TURNS: LabTurn[] = [
  { n: 2, clockStart: day(1), clockEnd: day(6), wake: { bars: 5 }, events: [{ at: day(3), kind: 'fill', symbol: 'DIS', text: 'Stop DIS exécuté.' }], summary: 'Rien de neuf.', openedAt: 2_000, endedAt: 2_100 },
  { n: 1, clockStart: day(0), clockEnd: day(1), wake: { onFill: true }, events: [], summary: 'Stratégie v1 écrite.', openedAt: 1_000, endedAt: 1_100 },
] as LabTurn[];
const TURN_NOTES: LabNote[] = [
  { id: 'n2', writtenAt: 2_050, kind: 'turn', body: 'Tour 2 : attente.' },
  { id: 'n1', writtenAt: 1_050, kind: 'turn', body: 'Tour 1 : DIS et AVGO posés.' },
];
const STRATEGIES: LabStrategy[] = [
  { version: 2, writtenAt: day(1), body: 'Longs seulement, stops plus larges.', reason: 'Deux stops trop serrés' },
  { version: 1, writtenAt: day(0), body: 'Longs seulement.', reason: 'Premier tour' },
];
const REVIEWS: LabNote[] = [{ id: 'r1', writtenAt: 2_060, kind: 'review', body: 'Les stops à 1 ATR sautent.' }];

describe('LabJournal', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('gives a turn the notes written while it was open', () => {
    expect(notesOfTurn(TURNS[0]!, TURN_NOTES).map((n) => n.id)).toEqual(['n2']);
    expect(notesOfTurn({ ...TURNS[0]!, endedAt: null }, [...TURN_NOTES, { id: 'late', writtenAt: 9_000, kind: 'turn', body: '' }]).map((n) => n.id)).toEqual(['n2', 'late']);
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
    render(<LabJournal base={base} revision="r" run={RUN} turnCost={0.45} controls={<span>réglages</span>} limits="limites" />);
    // The turns first, the latest open on its note and what its wake ran through.
    expect(await screen.findByText('Tour 2 : attente.')).toBeTruthy();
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
});
