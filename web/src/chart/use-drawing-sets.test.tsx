// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { DrawingSet } from '../../../shared/schemas.ts';
import { useDrawingSets } from './use-drawing-sets.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const set = (id: string, name: string): DrawingSet => ({ id, name, symbol: 'AIR', count: 2, lastPrice: 150, savedAt: 0 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the sets of drawings', () => {
  it('are read, saved, applied and removed at the engine, which refuses out loud', async () => {
    const stored = [set('a', 'Channel')];
    let refuse = false;
    const asked: [string, unknown][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (method !== 'GET') asked.push([`${method} ${url}`, init?.body ? JSON.parse(init.body as string) : null]);
        if (refuse) return json({ error: 'Set not found.' }, 404);
        if (method === 'DELETE') stored.splice(0);
        if (method === 'POST' && url === API.drawingSets) stored.push(set('b', 'Fibo'));
        return method === 'GET' ? json(stored) : json({});
      }),
    );
    const onApplied = vi.fn();
    const { result } = renderHook(() => useDrawingSets(onApplied));
    await waitFor(() => expect(result.current.sets?.map((s) => s.name)).toEqual(['Channel']));
    await act(() => result.current.save('Fibo', 'AIR', 151));
    await waitFor(() => expect(result.current.sets?.map((s) => s.name)).toEqual(['Channel', 'Fibo']));
    await act(() => result.current.apply(set('a', 'Channel'), 'MC', 4));
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([
      [`POST ${API.drawingSets}`, { name: 'Fibo', symbol: 'AIR', lastPrice: 151 }],
      [`POST ${API.drawingSets}/a/apply`, { symbol: 'MC', scale: 4 }],
    ]);
    refuse = true;
    await act(() => expect(result.current.apply(set('gone', 'Channel'), 'MC', 1)).rejects.toThrow('Set not found.'));
    expect(result.current.error).toBe('Set not found.');
    expect(onApplied).toHaveBeenCalledTimes(1);
    refuse = false;
    await act(() => result.current.remove(set('a', 'Channel')));
    await waitFor(() => expect(result.current.sets).toEqual([]));
    expect(result.current.error).toBeNull();
  });
});
