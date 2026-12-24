import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_STORAGE_KEY } from './theme.ts';

// initTheme reads the stored choice and the system's scheme: each case loads the module afresh in a fake page.
async function loadTheme({ stored, systemLight = false }: { stored: string | null; systemLight?: boolean }) {
  const saved = new Map<string, string>(stored === null ? [] : [[THEME_STORAGE_KEY, stored]]);
  const root = { dataset: {} as Record<string, string> };
  let systemChange: (() => void) | null = null;
  const media = { matches: systemLight, addEventListener: (_: string, listener: () => void) => (systemChange = listener) };
  vi.stubGlobal('window', { matchMedia: () => media });
  const statusBar = { content: '', setAttribute: (_: string, value: string) => (statusBar.content = value) };
  vi.stubGlobal('document', { documentElement: root, querySelector: () => statusBar });
  // The bar's colour in each theme, as styles.css gives it.
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => (root.dataset.theme === 'light' ? ' #ffffff' : ' #232930') }));
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  vi.resetModules();
  const theme = await import('./theme.ts');
  theme.initTheme();
  return { theme, root, saved, media, statusBar, system: () => systemChange?.() };
}

afterEach(() => vi.unstubAllGlobals());

describe('theme', () => {
  it('starts dark when nothing, or something unknown, was stored', async () => {
    expect((await loadTheme({ stored: null })).root.dataset.theme).toBe('dark');
    expect((await loadTheme({ stored: 'light-sauge' })).root.dataset.theme).toBe('dark');
  });

  it('applies and keeps the choice', async () => {
    const { theme, root, saved, statusBar } = await loadTheme({ stored: null });
    expect(statusBar.content).toBe('#232930');
    theme.setThemeChoice('light');
    expect(root.dataset.theme).toBe('light');
    // The phone's status bar goes with it.
    expect(statusBar.content).toBe('#ffffff');
    expect(saved.get(THEME_STORAGE_KEY)).toBe('light');
  });

  it('follows the system when asked, and when the system changes', async () => {
    const page = await loadTheme({ stored: 'system', systemLight: true });
    expect(page.root.dataset.theme).toBe('light');
    page.media.matches = false;
    page.system();
    expect(page.root.dataset.theme).toBe('dark');
  });
});

// The login and first-steps screens stay dark in the light theme: what it changes and .cockpit does not restate shows
// there in its light colour, on a dark panel.
describe('the night screens in the light theme', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const tokensOf = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return [...css.slice(start, css.indexOf('}', start)).matchAll(/(--[a-z0-9-]+):/g)].map((match) => match[1]!);
  };

  it('restate every colour of the interface the light theme changes', () => {
    const light = tokensOf(':root[data-theme="light"]');
    expect(light).toContain('--color-track');
    const chart = /^--color-(candle|level|volume|profile|open|series)(-|$)/;
    const night = new Set(tokensOf('.cockpit'));
    expect(light.filter((token) => !chart.test(token) && !night.has(token))).toEqual([]);
  });
});
