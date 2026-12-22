// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followKeyboard } from './keyboard.ts';

const covered = () => document.documentElement.style.getPropertyValue('--keyboard');

describe('followKeyboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives the height the keyboard covers, none for a page pinched larger', () => {
    const seen = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', seen);
    vi.stubGlobal('innerHeight', 800);
    followKeyboard();
    const change = (to: Partial<typeof seen>) => (Object.assign(seen, to), seen.dispatchEvent(new Event('resize')));
    change({ height: 500 });
    expect(covered()).toBe('300px');
    // The page slid up under the keyboard: that much less of it is covered.
    change({ offsetTop: 120 });
    expect(covered()).toBe('180px');
    change({ height: 400, offsetTop: 0, scale: 2 });
    expect(covered()).toBe('0px');
  });
});
