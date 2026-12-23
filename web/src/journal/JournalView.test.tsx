// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STREAM_EVENT } from '../../../shared/api.ts';
import type { CoachingNote, JournalRead } from '../../../shared/schemas.ts';
import type * as Api from '../api.ts';
import { JournalView, type JournalFilter } from './JournalView.tsx';

// The engine's stream, as the page listens to it: the test hands it the notes Hermes keeps.
const streamed = vi.hoisted(() => new Map<string, (data: unknown) => void>());
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  listen: (event: string, onData: (data: unknown) => void) => {
    streamed.set(event, onData);
    return () => streamed.delete(event);
  },
}));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const at = (day: number) => Date.UTC(2026, 11, day, 9);
const NOTES: CoachingNote[] = [
  { id: 7, kind: 'conversation', body: 'BTC.USD, 1W : neutre, on attend une clôture.', writtenAt: at(20), symbol: 'BTC.USD' },
  { id: 6, kind: 'signal', body: 'Signal du jour, 18 décembre 2026 : rien qui passe le filtre.', writtenAt: at(18), symbol: null },
  { id: 5, kind: 'note', body: 'SYM — position longue, ouverte jeudi.', writtenAt: at(14), symbol: 'SYM' },
  { id: 4, kind: 'review', body: "Bilan de la période d'observation, du 13 novembre au 13 décembre 2026.", writtenAt: at(14) - 1, symbol: null },
  { id: 3, kind: 'weekly', body: 'Semaine propre.', writtenAt: at(13), symbol: null },
  { id: 2, kind: 'note', body: 'DIM — Tradé dans la semaine.', writtenAt: at(6), symbol: null },
];

const ALL_READ: JournalRead = { seen: 7, unread: 0 };
// The journal as the page holds it: its section chosen here, how far it is read given.
function Journal({ read = ALL_READ, onRead = () => {}, onSymbol = () => {} }: { read?: JournalRead; onRead?: (seen: number) => void; onSymbol?: (symbol: string) => void }) {
  const [filter, setFilter] = useState<JournalFilter>('all');
  return <JournalView onSymbol={onSymbol} read={read} onRead={onRead} filter={filter} onFilter={setFilter} />;
}

const entries = () => screen.getAllByRole('listitem').map((li) => li.textContent);
const filters = () => screen.getByRole('radiogroup', { name: 'Notes montrées' });
const pick = (name: RegExp) => fireEvent.click(within(filters()).getByRole('radio', { name }));

describe('the journal', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('sorts the notes into sections, each with its count and its colour, and opens a note’s stock', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(NOTES)));
    const onSymbol = vi.fn();
    render(<Journal onSymbol={onSymbol} />);
    await screen.findByText('Semaine propre.');
    expect(within(filters()).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Tout6', 'Signaux1', 'Par valeur1', 'Revues2', 'Conversations1']);
    expect(entries()).toEqual([
      expect.stringMatching(/^Conversation/),
      expect.stringMatching(/^Signal du jour/),
      expect.stringMatching(/^Par valeur/),
      expect.stringMatching(/^Revue d'observation/),
      expect.stringMatching(/^Revue de la semaine/),
      expect.stringMatching(/^Note/),
    ]);
    const rules = screen.getAllByRole('listitem').map((li) => /border-(set|ink-2|warning|rule-strong)/.exec(li.className)?.[1]);
    expect(rules).toEqual(['ink-2', 'warning', 'rule-strong', 'set', 'set', 'rule-strong']);
    fireEvent.click(screen.getByRole('button', { name: 'BTC.USD' }));
    expect(onSymbol).toHaveBeenCalledWith('BTC.USD');

    pick(/^Signaux/);
    expect(entries()).toEqual([expect.stringMatching(/^Signal du jour/)]);
    // A note about a stock is in Par valeur; one about none stays under Tout.
    pick(/^Par valeur/);
    expect(entries()).toEqual([expect.stringMatching(/^Par valeur.*SYM — position longue/)]);
    pick(/^Revues/);
    expect(entries()).toEqual([expect.stringMatching(/^Revue d'observation/), expect.stringMatching(/^Revue de la semaine/)]);
    pick(/^Conversations/);
    expect(entries()).toEqual([expect.stringMatching(/^Conversation/)]);
  });

  it('says how notes get to each section when it has none', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    render(<Journal />);
    await screen.findByText(/^Pas encore de note\. Hermes écrit ici son signal du jour/);
    pick(/^Signaux/);
    screen.getByText(/^Pas encore de signal\. Chaque matin de bourse/);
    pick(/^Par valeur/);
    screen.getByText(/^Pas encore de note par valeur\. Chaque dimanche soir/);
    pick(/^Revues/);
    screen.getByText(/^Pas encore de revue\./);
    pick(/^Conversations/);
    screen.getByText(/^Pas encore de note de conversation\./);
  });

  it('marks the notes not read when it opens for the whole visit, reads up to the newest at once, and takes a note kept while open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(NOTES)));
    const onRead = vi.fn();
    const { rerender } = render(<Journal read={{ seen: 5, unread: 2 }} onRead={onRead} />);
    await screen.findByText('Semaine propre.');
    const fresh = () => screen.getAllByRole('listitem').map((li) => within(li).queryByText('Nouveau') !== null);
    expect(fresh()).toEqual([true, true, false, false, false, false]);
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith(7));
    // Read now, by this page: the marks stay until the journal is left.
    rerender(<Journal read={ALL_READ} onRead={onRead} />);
    expect(fresh()).toEqual([true, true, false, false, false, false]);
    const kept: CoachingNote = { id: 8, kind: 'signal', body: 'Signal du jour, 21 décembre 2026 : SYM.', writtenAt: at(21), symbol: 'SYM' };
    act(() => streamed.get(STREAM_EVENT.note)?.(kept));
    expect(entries()[0]).toMatch(/^Signal du jour.*Nouveau.*21 décembre 2026 : SYM/);
    expect(onRead).toHaveBeenLastCalledWith(8);
  });
});
