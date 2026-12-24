// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STREAM_EVENT } from '../../../shared/api.ts';
import type { CoachingNote, DeskAlert, PriceAlert } from '../../../shared/schemas.ts';
import type * as Api from '../api.ts';
import { AlertStack } from './AlertStack.tsx';

// The engine's stream, as the page listens to it: the test hands it the alerts.
const streamed = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>(), chimes: [] as number[] }));
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  listen: (event: string, onData: (data: unknown) => void) => {
    streamed.handlers.set(event, onData);
    return () => streamed.handlers.delete(event);
  },
}));
vi.mock('../chime.ts', () => ({ chime: (count: number) => streamed.chimes.push(count) }));
const emit = (event: string, data: unknown) => act(() => streamed.handlers.get(event)?.(data));

const MARGIN: DeskAlert = { key: 'margin-low', message: '**Low margin cushion**\n12%, under your minimum of 20%.', at: 1 };
const PRICE = { id: 'p1', symbol: 'AIR', currency: 'EUR', price: 155, triggeredPrice: 155.25, triggeredAt: 2, note: null } as unknown as PriceAlert;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  streamed.chimes.length = 0;
});

describe('the alerts on screen', () => {
  it('shows each alert until closed, newest first, with a sound', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    render(<AlertStack onNote={() => {}} />);
    emit(STREAM_EVENT.alert, MARGIN);
    emit(STREAM_EVENT.priceAlert, PRICE);
    const cards = screen.getAllByRole('alert');
    expect(cards.map((card) => card.querySelector('h3')?.textContent)).toEqual(['Price alert: AIR', 'Low margin cushion']);
    expect(cards[1]!.textContent).toContain('12%, under your minimum of 20%.');
    expect(cards[1]!.className).toContain('border-critical');
    expect(streamed.chimes).toEqual([2, 2]);
    // The same alert again (a reminder a day later is another): one card.
    emit(STREAM_EVENT.alert, MARGIN);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close the alert' })[0]!);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('stays silent when the sound is unticked', async () => {
    localStorage.setItem('flight-desk:notifications', JSON.stringify({ alertSound: false }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    render(<AlertStack onNote={() => {}} />);
    emit(STREAM_EVENT.alert, MARGIN);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(streamed.chimes).toEqual([]);
  });

  it('tells a note Hermes keeps by its kind and stock, without a sound, and opens it in the journal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    const onNote = vi.fn();
    render(<AlertStack onNote={onNote} />);
    const note: CoachingNote = { id: 9, kind: 'signal', body: '## **Daily signal, December 21, 2026**\nSYM: an earnings beat.', writtenAt: 3, symbol: 'SYM' };
    emit(STREAM_EVENT.note, note);
    emit(STREAM_EVENT.note, { id: 10, kind: 'weekly', body: 'A clean week.', writtenAt: 4, symbol: null } satisfies CoachingNote);
    expect(screen.getAllByRole('status').map((card) => card.textContent)).toEqual(['Hermes: Weekly reviewA clean week.×', 'Hermes: Daily signal on SYMDaily signal, December 21, 2026×']);
    expect(streamed.chimes).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /^Hermes: Daily signal on SYM/ }));
    expect(onNote).toHaveBeenCalledWith(note);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});
