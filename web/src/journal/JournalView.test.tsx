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
  { id: 7, kind: 'conversation', body: 'BTC.USD, 1W: neutral, waiting for a close.', writtenAt: at(20), symbol: 'BTC.USD' },
  { id: 6, kind: 'signal', body: 'Daily signal, December 18, 2026: nothing passes the filter.', writtenAt: at(18), symbol: null },
  { id: 5, kind: 'note', body: 'SYM — long position, opened on Thursday.', writtenAt: at(14), symbol: 'SYM' },
  { id: 4, kind: 'review', body: "Observation period review, November 13 to December 13, 2026.", writtenAt: at(14) - 1, symbol: null },
  { id: 3, kind: 'weekly', body: 'A clean week.', writtenAt: at(13), symbol: null },
  { id: 2, kind: 'note', body: 'DIM — Traded during the week.', writtenAt: at(6), symbol: null },
];

const ALL_READ: JournalRead = { seen: 7, unread: 0 };
// The journal as the page holds it: its section chosen here, how far it is read given.
function Journal({ read = ALL_READ, onRead = () => {}, onSymbol = () => {} }: { read?: JournalRead; onRead?: (seen: number) => void; onSymbol?: (symbol: string) => void }) {
  const [filter, setFilter] = useState<JournalFilter>('all');
  return <JournalView onSymbol={onSymbol} read={read} onRead={onRead} filter={filter} onFilter={setFilter} />;
}

const entries = () => screen.getAllByRole('listitem').map((li) => li.textContent);
const filters = () => screen.getByRole('radiogroup', { name: 'Notes shown' });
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
    await screen.findByText('A clean week.');
    expect(within(filters()).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['All6', 'Signals1', 'By stock1', 'Reviews2', 'Conversations2']);
    expect(entries()).toEqual([
      expect.stringMatching(/^Conversation/),
      expect.stringMatching(/^Daily signal/),
      expect.stringMatching(/^By stock/),
      expect.stringMatching(/^Observation review/),
      expect.stringMatching(/^Weekly review/),
      expect.stringMatching(/^Note/),
    ]);
    const rules = screen.getAllByRole('listitem').map((li) => /border-(set|ink-2|warning|rule-strong)/.exec(li.className)?.[1]);
    expect(rules).toEqual(['ink-2', 'warning', 'rule-strong', 'set', 'set', 'ink-2']);
    fireEvent.click(screen.getByRole('button', { name: 'BTC.USD' }));
    expect(onSymbol).toHaveBeenCalledWith('BTC.USD');

    pick(/^Signals/);
    expect(entries()).toEqual([expect.stringMatching(/^Daily signal/)]);
    // A note about a stock is in Par valeur; one about none stays under Tout.
    pick(/^By stock/);
    expect(entries()).toEqual([expect.stringMatching(/^By stock.*SYM — long position/)]);
    pick(/^Reviews/);
    expect(entries()).toEqual([expect.stringMatching(/^Observation review/), expect.stringMatching(/^Weekly review/)]);
    // The note about no stock is there too.
    pick(/^Conversations/);
    expect(entries()).toEqual([expect.stringMatching(/^Conversation/), expect.stringMatching(/^Note/)]);
  });

  it('shows Hermes’ bullets and bold as such, a review’s detail folded, and every word and number of the other notes', async () => {
    const weekly = 'Weekly review, week of March 2, 2026: 9 trades — 3 plans followed\n\n- What is happening: −1.35 R.\n- For you: PEP has no stop.\n\n## **Detail**\n\n- Trades of the week (from Mon Mar 2): KO in 61.20.';
    const conversation = 'KO, 1W\nTwo ways in:\n1. A close above 64.05.\n2. A return to 58.\n\n3) Neither: wait.\n- One more thing.\nBy price:\n1. 64.05 — a close above it\n2. 58 — a return to it';
    vi.stubGlobal('fetch', vi.fn(async () => json([{ ...NOTES[0], body: conversation }, { ...NOTES[4], body: weekly }])));
    const { container } = render(<Journal />);
    expect((await screen.findByText('What is happening')).tagName).toBe('STRONG');
    expect(screen.getByText(/^Weekly review, week of March 2/).tagName).toBe('STRONG');
    expect(container.textContent).not.toMatch(/\*\*|##/);
    const detail = container.querySelector('details')!;
    expect(detail.open).toBe(false);
    expect(within(detail).getByText('Detail').tagName).toBe('SUMMARY');
    expect(within(detail).getByText('Trades of the week').closest('li')!.textContent).toBe('Trades of the week (from Mon Mar 2): KO in 61.20.');
    // A numbered list keeps its numbers, a list of dots after it has none.
    const items = [...container.querySelector('li')!.querySelectorAll('li')];
    expect(items.map((li) => [li.parentElement!.tagName, li.getAttribute('value'), li.textContent])).toEqual([
      ['OL', '1', 'A close above 64.05.'],
      ['OL', '2', 'A return to 58.'],
      ['OL', '3', 'Neither: wait.'],
      ['UL', null, 'One more thing.'],
      ['OL', '1', '64.05 — a close above it'],
      ['OL', '2', '58 — a return to it'],
    ]);
  });

  it('says how notes get to each section when it has none', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json([])));
    render(<Journal />);
    await screen.findByText(/^No note yet\. This is where Hermes writes his daily signal/);
    pick(/^Signals/);
    screen.getByText(/No signal yet\. Every trading morning, Hermes flags what stands out among your positions and lists, or tells you nothing does\./);
    pick(/^By stock/);
    screen.getByText(/No note by stock yet\. Every Sunday evening, Hermes writes one on each stock you held or traded that week on your live account\./);
    pick(/^Reviews/);
    screen.getByText(/^No review yet\./);
    pick(/^Conversations/);
    screen.getByText(/^No conversation note yet\./);
  });

  it('marks the notes not read when it opens for the whole visit, reads up to the newest at once, and takes a note kept while open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(NOTES)));
    const onRead = vi.fn();
    const { rerender } = render(<Journal read={{ seen: 5, unread: 2 }} onRead={onRead} />);
    await screen.findByText('A clean week.');
    const fresh = () => screen.getAllByRole('listitem').map((li) => within(li).queryByText('New') !== null);
    expect(fresh()).toEqual([true, true, false, false, false, false]);
    await waitFor(() => expect(onRead).toHaveBeenLastCalledWith(7));
    // Read now, by this page: the marks stay until the journal is left.
    rerender(<Journal read={ALL_READ} onRead={onRead} />);
    expect(fresh()).toEqual([true, true, false, false, false, false]);
    const kept: CoachingNote = { id: 8, kind: 'signal', body: 'Daily signal, December 21, 2026: SYM.', writtenAt: at(21), symbol: 'SYM' };
    act(() => streamed.get(STREAM_EVENT.note)?.(kept));
    expect(entries()[0]).toMatch(/^Daily signal.*New.*December 21, 2026: SYM/);
    expect(onRead).toHaveBeenLastCalledWith(8);
  });
});
