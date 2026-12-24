// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_INDICATORS } from '../../../shared/desk-voice.ts';
import { CATALOG } from '../chart/indicator-catalog.ts';
import type { useVoice, VoiceCard } from './use-voice.ts';
import { VoiceBar, VoiceButton } from './VoiceBar.tsx';

// The bars are drawn on a canvas jsdom does not paint: every call of its pen does nothing.
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => undefined }) as never);
afterEach(cleanup);

const voiceWith = (patch: Partial<ReturnType<typeof useVoice>>) =>
  ({ state: 'listening', error: null, heard: null, cards: [], analyser: () => null, session: () => 'page-1', ...patch }) as ReturnType<typeof useVoice>;

describe('the voice bar', () => {
  it('shows the words heard, then a card for each thing Hermes did, an order prepared set apart', () => {
    const cards: VoiceCard[] = [
      { id: 0, text: 'NVDA · 15m', tone: 'done' },
      { id: 1, text: 'Buy 69 NVDA at 112, stop 108, target 125: check the ticket and send.', tone: 'prepared' },
    ];
    render(<VoiceBar voice={voiceWith({ state: 'thinking', heard: 'open Nvidia on fifteen minutes', cards })} />);
    expect(screen.getByRole('status').textContent).toContain('Hermes is thinking…');
    expect(screen.getByLabelText('What Hermes heard').textContent).toBe('“open Nvidia on fifteen minutes”');
    const shown = within(screen.getByRole('list', { name: 'What Hermes did' })).getAllByRole('listitem');
    expect(shown.map((card) => [card.dataset.tone, card.textContent])).toEqual([
      ['done', '✓NVDA · 15m'],
      ['prepared', '◆Buy 69 NVDA at 112, stop 108, target 125: check the ticket and send.'],
    ]);
  });

  it('opens the journal from the card of a note Hermes kept', () => {
    const onOpen = vi.fn();
    render(<VoiceBar voice={voiceWith({ cards: [{ id: 0, text: 'Note on BTC.USD kept in your journal.', tone: 'done', open: 'journal' }] })} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the journal' }));
    expect(onOpen).toHaveBeenCalledWith('journal');
  });

  it('quotes the words heard the English way', () => {
    render(<VoiceBar voice={voiceWith({ state: 'thinking', heard: 'open Nvidia on fifteen minutes' })} />);
    expect(screen.getByLabelText('What Hermes heard').textContent).toBe('“open Nvidia on fifteen minutes”');
  });

  it('names the key’s next step on its button, and closes on the other', () => {
    const talk = vi.fn();
    const close = vi.fn();
    const { rerender } = render(<VoiceBar voice={voiceWith({ state: 'listening', talk, close })} />);
    const steps = (['waiting', 'listening', 'thinking', 'speaking'] as const).map((state) => {
      rerender(<VoiceBar voice={voiceWith({ state, talk, close })} />);
      return [screen.getByRole('status').textContent, screen.getByRole('button', { name: /^(Talk|Send|Interrupt)/ }).textContent];
    });
    expect(steps).toEqual([
      ['Hermes is waitingTalkCtrl+E×', 'TalkCtrl+E'],
      ['Hermes is listeningSendCtrl+E×', 'SendCtrl+E'],
      ['Hermes is thinking…InterruptCtrl+E×', 'InterruptCtrl+E'],
      ['Hermes is speakingInterruptCtrl+E×', 'InterruptCtrl+E'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: /^Interrupt/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Close the conversation' }));
    expect([talk.mock.calls.length, close.mock.calls.length]).toEqual([1, 1]);
  });

  it('tells a failed turn over the bar, which goes on saying what Hermes does and what the key does', () => {
    render(<VoiceBar voice={voiceWith({ state: 'waiting', error: 'Hermes does not answer.', heard: 'where is the support' })} />);
    expect(screen.getByRole('alert').textContent).toBe('Hermes does not answer.');
    expect(screen.getByRole('status').textContent).toBe('Hermes is waitingTalkCtrl+E×');
    expect(screen.getByLabelText('What Hermes heard')).toBeTruthy();
  });

  it('shows neither words nor cards before Hermes has heard anything, and nothing at all once closed', () => {
    const { rerender, container } = render(<VoiceBar voice={voiceWith({})} />);
    expect(screen.queryByLabelText('What Hermes heard')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    rerender(<VoiceBar voice={voiceWith({ state: 'off' })} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the button that opens the voice', () => {
  it('opens it without a keyboard, naming the key, and goes once it is open', () => {
    const talk = vi.fn();
    const { rerender, container } = render(<VoiceButton voice={{ state: 'off', error: null, talk }} />);
    const button = screen.getByRole('button', { name: 'Talk to HermesCtrl+E' });
    expect(button.title).toBe('Ctrl+E: talk to Hermes aloud');
    fireEvent.click(button);
    expect(talk).toHaveBeenCalledOnce();
    rerender(<VoiceButton voice={{ state: 'listening', error: null, talk }} />);
    expect(container.innerHTML).toBe('');
  });

  it('says why the microphone was not given, the bar saying it too, with no button to talk in it', () => {
    const error = 'Microphone blocked: allow it for the desk in the browser.';
    render(<VoiceButton voice={{ state: 'off', error, talk: vi.fn() }} />);
    expect(screen.getByRole('button', { name: /^Talk to Hermes/ }).title).toBe(error);
    cleanup();
    render(<VoiceBar voice={voiceWith({ state: 'off', error })} />);
    expect(screen.getByRole('status').textContent).toBe(`${error}×`);
    expect(screen.queryByRole('button', { name: /^Talk/ })).toBeNull();
  });
});

describe('the indicators Hermes names', () => {
  it('are the chart’s own, every one of them', () => {
    expect(Object.keys(VOICE_INDICATORS).sort()).toEqual(Object.keys(CATALOG).sort());
  });
});
