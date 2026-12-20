import { afterEach, describe, expect, it, vi } from 'vitest';
import { cssVar, readTokens, withAlpha } from './tokens.ts';

// The page's CSS variables as getComputedStyle gives them: every colour, the font and its small size.
const stubCss = (values: Record<string, string>) => {
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => values[name] ?? (name.startsWith('--color-') ? '#112233' : '') }));
};

describe('tokens', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads every colour as #rrggbb, a short one widened, with the font and its size', () => {
    stubCss({ '--color-set': '#2de', '--font-figure': 'B612, sans-serif', '--text-2xs': '11px' });
    const tokens = readTokens();
    expect(tokens.set).toBe('#22ddee');
    expect(tokens.night).toBe('#112233');
    expect(tokens.font).toBe('B612, sans-serif');
    expect(tokens.fontSize).toBe(11);
  });

  it('refuses a missing variable and a colour in another format', () => {
    stubCss({ '--font-figure': 'B612', '--text-2xs': '11px', '--color-good': 'rgb(0, 128, 0)' });
    expect(() => readTokens()).toThrow('Token --color-good attendu au format #rrggbb, reçu rgb(0, 128, 0)');
    stubCss({ '--text-2xs': '11px' });
    expect(() => readTokens()).toThrow('Token CSS manquant : --font-figure');
  });

  it('writes a colour with its transparency, and a token as its CSS variable', () => {
    expect(withAlpha('#22d3ee', 0.2)).toBe('rgba(34, 211, 238, 0.2)');
    expect(cssVar('critical')).toBe('var(--color-critical)');
  });
});
