import { afterEach, describe, expect, it, vi } from 'vitest';

// initTheme reads the stored choice and the system's scheme: each case loads the module afresh in a fake page.
async function loadTheme({ stored, systemLight = false }: { stored: string | null; systemLight?: boolean }) {
  const saved = new Map<string, string>(stored === null ? [] : [['flight-desk:theme', stored]]);
  const root = { dataset: {} as Record<string, string> };
  let systemChange: (() => void) | null = null;
  const media = { matches: systemLight, addEventListener: (_: string, listener: () => void) => (systemChange = listener) };
  vi.stubGlobal('window', { matchMedia: () => media });
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  vi.resetModules();
  const theme = await import('./theme.ts');
  theme.initTheme();
  return { theme, root, saved, media, system: () => systemChange?.() };
}

afterEach(() => vi.unstubAllGlobals());

describe('theme', () => {
  it('starts dark when nothing, or something unknown, was stored', async () => {
    expect((await loadTheme({ stored: null })).root.dataset.theme).toBe('dark');
    expect((await loadTheme({ stored: 'light-sauge' })).root.dataset.theme).toBe('dark');
  });

  it('applies and keeps the choice', async () => {
    const { theme, root, saved } = await loadTheme({ stored: null });
    theme.setThemeChoice('light');
    expect(root.dataset.theme).toBe('light');
    expect(saved.get('flight-desk:theme')).toBe('light');
  });

  it('follows the system when asked, and when the system changes', async () => {
    const page = await loadTheme({ stored: 'system', systemLight: true });
    expect(page.root.dataset.theme).toBe('light');
    page.media.matches = false;
    page.system();
    expect(page.root.dataset.theme).toBe('dark');
  });
});
