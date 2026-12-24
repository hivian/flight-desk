import { describe, expect, it } from 'vitest';
import type { VoiceEvent } from '../../../shared/desk-voice.ts';
import { createDeskVoice } from './desk-voice.ts';

describe('the desk driven by voice', () => {
  const voiced = () => {
    const events: VoiceEvent[] = [];
    return { voice: createDeskVoice((event) => events.push(event)), events };
  };

  it('tells the words heard to the page that talks, then its commands while the turn runs', () => {
    const { voice, events } = voiced();
    voice.begin('page-1', 'open Nvidia on fifteen minutes');
    expect(voice.command({ kind: 'show', symbol: 'NVDA', period: '15m', view: 'chart' }, 'NVDA · 15m')).toBe(true);
    voice.did('Alert set on NVDA at 115.');
    expect(events).toEqual([
      { kind: 'heard', session: 'page-1', text: 'open Nvidia on fifteen minutes' },
      { kind: 'command', session: 'page-1', command: { kind: 'show', symbol: 'NVDA', period: '15m', view: 'chart' }, text: 'NVDA · 15m' },
      { kind: 'done', session: 'page-1', text: 'Alert set on NVDA at 115.' },
    ]);
  });

  it('sends nothing out of a turn: Hermes called from elsewhere changes no screen', () => {
    const { voice, events } = voiced();
    expect(voice.talking()).toBe(false);
    expect(voice.command({ kind: 'indicators', add: ['RSI'], remove: [] }, '+ RSI')).toBe(false);
    voice.did('Alert set.');
    voice.begin('page-1', 'bonjour');
    voice.end('page-1');
    expect(voice.command({ kind: 'indicators', add: ['RSI'], remove: [] }, '+ RSI')).toBe(false);
    expect(events).toEqual([{ kind: 'heard', session: 'page-1', text: 'bonjour' }]);
  });

  it('keeps the newest turn when another page starts talking: the older one ending leaves it be', () => {
    const { voice, events } = voiced();
    voice.begin('page-1', 'a');
    voice.begin('page-2', 'two');
    voice.end('page-1');
    voice.did('done');
    expect(events.at(-1)).toEqual({ kind: 'done', session: 'page-2', text: 'done' });
  });
});
