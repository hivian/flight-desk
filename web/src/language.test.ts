// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { language, t } from '../../shared/i18n.ts';
import { setLanguageChoice, syncLanguageWithEngine } from './language.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const calls = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url} ${((init as RequestInit | undefined)?.body as string | undefined) ?? ''}`.trim());

describe('the desk language in the page', () => {
  afterEach(() => {
    setLanguageChoice('fr');
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('applies the choice at once, keeps a copy in the browser and sends it to the engine', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    setLanguageChoice('en');
    expect(language()).toBe('en');
    expect(t('Réglages')).toBe('Settings');
    expect(document.documentElement.lang).toBe('en');
    expect(localStorage.getItem('flight-desk:language')).toBe('en');
    expect(calls()).toEqual(['PUT /api/prefs/language "en"']);
  });

  it("takes the engine's language over the browser's, and seeds an engine without one", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json('en')));
    await syncLanguageWithEngine();
    expect(language()).toBe('en');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'PUT' ? new Response(null, { status: 204 }) : json({ error: 'none' }, 404))));
    await syncLanguageWithEngine();
    expect(language()).toBe('en');
    expect(calls()).toEqual(['GET /api/prefs/language', 'PUT /api/prefs/language "en"']);
  });
});
