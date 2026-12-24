// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followKeyboard, followTouch } from './keyboard.ts';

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

describe('followTouch', () => {
  it('says the desk is used by touch until a mouse or Tab says otherwise, a field typed in changing nothing', () => {
    followTouch();
    const touched = () => document.documentElement.hasAttribute('data-touch');
    const point = (pointerType: string) => window.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType }));
    const press = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    expect(touched()).toBe(false);
    point('touch');
    press('5');
    expect(touched()).toBe(true);
    press('Tab');
    expect(touched()).toBe(false);
    point('touch');
    point('mouse');
    expect(touched()).toBe(false);
  });
});
