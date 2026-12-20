// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoachingNote } from '../../../shared/schemas.ts';
import { JournalView } from './JournalView.tsx';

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
    render(<JournalView onSymbol={onSymbol} />);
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
    render(<JournalView onSymbol={() => {}} />);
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
});
