// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_INDICATORS } from '../../../shared/desk-voice.ts';
import { setLanguage } from '../../../shared/i18n.ts';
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
      { id: 1, text: 'Achat 69 NVDA à 112, stop 108, objectif 125 : vérifie le ticket et envoie.', tone: 'prepared' },
    ];
    render(<VoiceBar voice={voiceWith({ state: 'thinking', heard: 'ouvre Nvidia en quinze minutes', cards })} />);
    expect(screen.getByRole('status').textContent).toContain('Hermes réfléchit…');
    expect(screen.getByLabelText('Ce que Hermes a entendu').textContent).toBe('« ouvre Nvidia en quinze minutes »');
    const shown = within(screen.getByRole('list', { name: 'Ce que Hermes a fait' })).getAllByRole('listitem');
    expect(shown.map((card) => [card.dataset.tone, card.textContent])).toEqual([
      ['done', '✓NVDA · 15m'],
      ['prepared', '◆Achat 69 NVDA à 112, stop 108, objectif 125 : vérifie le ticket et envoie.'],
    ]);
  });

  it('opens the journal from the card of a note Hermes kept', () => {
    const onOpen = vi.fn();
    render(<VoiceBar voice={voiceWith({ cards: [{ id: 0, text: 'Note sur BTC.USD gardée dans ton journal.', tone: 'done', open: 'journal' }] })} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ouvrir le journal' }));
    expect(onOpen).toHaveBeenCalledWith('journal');
  });

  it('quotes the words heard the English way in English', () => {
    setLanguage('en');
    try {
      render(<VoiceBar voice={voiceWith({ state: 'thinking', heard: 'open Nvidia on fifteen minutes' })} />);
      expect(screen.getByLabelText('What Hermes heard').textContent).toBe('“open Nvidia on fifteen minutes”');
    } finally {
      setLanguage('fr');
    }
  });

  it('names the key’s next step on its button, and closes on the other', () => {
    const talk = vi.fn();
    const close = vi.fn();
    const { rerender } = render(<VoiceBar voice={voiceWith({ state: 'listening', talk, close })} />);
    const steps = (['waiting', 'listening', 'thinking', 'speaking'] as const).map((state) => {
      rerender(<VoiceBar voice={voiceWith({ state, talk, close })} />);
      return [screen.getByRole('status').textContent, screen.getByRole('button', { name: /^(Parler|Envoyer|Couper)/ }).textContent];
    });
    expect(steps).toEqual([
      ['Hermes attendParlerCtrl+E×', 'ParlerCtrl+E'],
      ['Hermes écouteEnvoyerCtrl+E×', 'EnvoyerCtrl+E'],
      ['Hermes réfléchit…CouperCtrl+E×', 'CouperCtrl+E'],
      ['Hermes parleCouperCtrl+E×', 'CouperCtrl+E'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: /^Couper/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Fermer la conversation' }));
    expect([talk.mock.calls.length, close.mock.calls.length]).toEqual([1, 1]);
  });

  it('tells a failed turn over the bar, which goes on saying what Hermes does and what the key does', () => {
    render(<VoiceBar voice={voiceWith({ state: 'waiting', error: 'Hermes ne répond pas.', heard: 'où est le support' })} />);
    expect(screen.getByRole('alert').textContent).toBe('Hermes ne répond pas.');
    expect(screen.getByRole('status').textContent).toBe('Hermes attendParlerCtrl+E×');
    expect(screen.getByLabelText('Ce que Hermes a entendu')).toBeTruthy();
  });

  it('shows neither words nor cards before Hermes has heard anything, and nothing at all once closed', () => {
    const { rerender, container } = render(<VoiceBar voice={voiceWith({})} />);
    expect(screen.queryByLabelText('Ce que Hermes a entendu')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    rerender(<VoiceBar voice={voiceWith({ state: 'off' })} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the button that opens the voice', () => {
  it('opens it without a keyboard, naming the key, and goes once it is open', () => {
    const talk = vi.fn();
    const { rerender, container } = render(<VoiceButton voice={{ state: 'off', error: null, talk }} />);
    const button = screen.getByRole('button', { name: 'Parler à HermesCtrl+E' });
    expect(button.title).toBe('Ctrl+E : parler à Hermes de vive voix');
    fireEvent.click(button);
    expect(talk).toHaveBeenCalledOnce();
    rerender(<VoiceButton voice={{ state: 'listening', error: null, talk }} />);
    expect(container.innerHTML).toBe('');
  });

  it('says why the microphone was not given, the bar saying it too, with no button to talk in it', () => {
    const error = 'Micro refusé : autorise-le pour le poste dans le navigateur.';
    render(<VoiceButton voice={{ state: 'off', error, talk: vi.fn() }} />);
    expect(screen.getByRole('button', { name: /^Parler à Hermes/ }).title).toBe(error);
    cleanup();
    render(<VoiceBar voice={voiceWith({ state: 'off', error })} />);
    expect(screen.getByRole('status').textContent).toBe(`${error}×`);
    expect(screen.queryByRole('button', { name: /^Parler/ })).toBeNull();
  });
});

describe('the indicators Hermes names', () => {
  it('are the chart’s own, every one of them', () => {
    expect(Object.keys(VOICE_INDICATORS).sort()).toEqual(Object.keys(CATALOG).sort());
  });
});
