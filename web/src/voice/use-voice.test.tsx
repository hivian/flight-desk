// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceState } from './speech.ts';
import { useVoiceKeys } from './use-voice.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
beforeEach(() => vi.useFakeTimers());

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  vi.runAllTimers();
  return event;
};
const keys = (state: VoiceState, allowed = true) => {
  const voice = { state, error: null, talk: vi.fn(), close: vi.fn() };
  renderHook(() => useVoiceKeys(voice, allowed));
  return voice;
};

describe('the voice keys', () => {
  it('take Cmd+E and Ctrl+E, once per press, for the next step of the conversation', () => {
    const voice = keys('off');
    expect(press({ key: 'e', metaKey: true }).defaultPrevented).toBe(true);
    press({ key: 'E', ctrlKey: true });
    press({ key: 'e', ctrlKey: true, repeat: true });
    press({ key: 'e', ctrlKey: true, shiftKey: true });
    expect(voice.talk).toHaveBeenCalledTimes(2);
  });

  it('leave Cmd+E to the browser when the voice is off in Settings', () => {
    const voice = keys('off', false);
    expect(press({ key: 'e', metaKey: true }).defaultPrevented).toBe(false);
    expect(voice.talk).not.toHaveBeenCalled();
  });

  it('close the voice on Escape, whatever Hermes is doing', () => {
    for (const state of ['waiting', 'listening', 'thinking', 'speaking'] as const) {
      const voice = keys(state);
      press({ key: 'Escape' });
      expect(voice.close).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it('leave Escape alone with the voice closed', () => {
    const voice = keys('off');
    press({ key: 'Escape' });
    expect(voice.close).not.toHaveBeenCalled();
  });

  it('leave Escape to a modal dialog or a menu open', () => {
    const query = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((selector: string) => (selector.includes('dialog:modal') ? document.body : query(selector)));
    const voice = keys('listening');
    press({ key: 'Escape' });
    expect(voice.close).not.toHaveBeenCalled();
  });

  it('leave Escape to a handler that took it, even one listening after the voice', () => {
    const voice = keys('speaking');
    const drawing = (event: KeyboardEvent) => event.key === 'Escape' && event.preventDefault();
    window.addEventListener('keydown', drawing);
    try {
      press({ key: 'Escape' });
      expect(voice.close).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', drawing);
    }
    press({ key: 'Escape' });
    expect(voice.close).toHaveBeenCalledTimes(1);
  });
});
