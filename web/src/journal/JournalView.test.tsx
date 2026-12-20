// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoachingNote } from '../../../shared/schemas.ts';
import { JournalView } from './JournalView.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const NOTES: CoachingNote[] = [
  { id: 3, kind: 'conversation', body: 'BTC.USD, 1W : neutre, on attend une clôture.', writtenAt: Date.UTC(2026, 11, 20, 11), symbol: 'BTC.USD' },
  { id: 2, kind: 'weekly', body: 'Semaine propre.', writtenAt: Date.UTC(2026, 11, 13, 18), symbol: null },
  { id: 1, kind: 'note', body: 'Trop de trades le vendredi.', writtenAt: Date.UTC(2026, 11, 6, 18), symbol: null },
];

describe('the journal', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lists every note of Hermes, newest first, each kind on its own, and opens a note's stock", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(NOTES)));
    const onSymbol = vi.fn();
    render(<JournalView onSymbol={onSymbol} />);
    await screen.findByText('Semaine propre.');
    const entries = () => screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(entries()).toEqual([expect.stringMatching(/^Conversation/), expect.stringMatching(/^Analyse de la semaine/), expect.stringMatching(/^Note/)]);
    fireEvent.click(screen.getByRole('button', { name: 'BTC.USD' }));
    expect(onSymbol).toHaveBeenCalledWith('BTC.USD');
    const filters = screen.getByRole('radiogroup', { name: 'Notes montrées' });
    fireEvent.click(within(filters).getByRole('radio', { name: 'Conversations' }));
    expect(entries()).toEqual([expect.stringMatching(/^Conversation/)]);
    fireEvent.click(within(filters).getByRole('radio', { name: 'Semaines' }));
    expect(entries()).toEqual([expect.stringMatching(/^Analyse de la semaine/)]);
  });

  it('says where the notes come from when there is none', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    render(<JournalView onSymbol={() => {}} />);
    await screen.findByText(/Pas encore de note/);
  });
});
