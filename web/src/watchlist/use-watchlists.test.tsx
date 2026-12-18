// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { useWatchlists } from './use-watchlists.ts';

const state = (names: string[]) => ({ watchlists: names.map((name, i) => ({ id: `w${i}`, name, symbols: [], rows: [] })), instruments: [{ symbol: 'AIR' }] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('watchlists in the page', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the lists, sends each change to its route, takes the state answered, and says a refusal', async () => {
    const asked: [string, string][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        asked.push([init?.method ?? 'GET', url]);
        if (init?.method === 'DELETE' && url === `${API.watchlists}/w0`) return json({ error: 'Garde au moins une liste.' }, 409);
        return json(state(init?.method === 'POST' && url === API.watchlists ? ['Première', 'Seconde'] : ['Première']));
      }),
    );
    const instruments = vi.fn();
    const { result } = renderHook(() => useWatchlists(instruments));
    await waitFor(() => expect(result.current.watchlists).toHaveLength(1));
    await act(async () => void (await result.current.create('Seconde')));
    expect(result.current.watchlists).toHaveLength(2);
    expect(instruments).toHaveBeenCalledWith([{ symbol: 'AIR' }]);
    await act(async () => {
      await result.current.rename('w0', 'Principale');
      await result.current.add('w0', { symbol: 'TTE', currency: 'EUR', exchange: 'SBF' });
      await result.current.removeItem('w0', 'ES1!');
      await result.current.reorder('w0', ['AIR']);
      await result.current.addSection('w0', 'Tech');
      await result.current.renameSection('w0', 's1', 'Énergie');
      await result.current.removeSection('w0', 's1');
    });
    await act(async () => void (await result.current.remove('w0').catch(() => undefined)));
    expect(result.current.error).toBe('Garde au moins une liste.');
    expect(asked.slice(2)).toEqual([
      ['PATCH', `${API.watchlists}/w0`],
      ['POST', `${API.watchlists}/w0/items`],
      ['DELETE', `${API.watchlists}/w0/items/ES1!`],
      ['PUT', `${API.watchlists}/w0/items`],
      ['POST', `${API.watchlists}/w0/sections`],
      ['PATCH', `${API.watchlists}/w0/sections/s1`],
      ['DELETE', `${API.watchlists}/w0/sections/s1`],
      ['DELETE', `${API.watchlists}/w0`],
    ]);
  });

  it('says the lists did not load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    const { result } = renderHook(() => useWatchlists(() => undefined));
    await waitFor(() => expect(result.current.error).toMatch(/^Watchlists non chargées/));
  });
});
