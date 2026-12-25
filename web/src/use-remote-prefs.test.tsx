// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRemotePrefs } from './use-remote-prefs.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Pref = { n: number };
const parse = (stored: unknown): Pref => (typeof stored === 'object' && stored !== null && typeof (stored as Pref).n === 'number' ? { n: (stored as Pref).n } : { n: 0 });
const calls = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url} ${((init as RequestInit | undefined)?.body as string | undefined) ?? ''}`.trim());

describe('useRemotePrefs', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("starts on the browser's copy, takes the engine's once it comes, and sends each change a moment later", async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'PUT' ? new Response(null, { status: 204 }) : json({ n: 5 }))));
    localStorage.setItem('k', JSON.stringify({ n: 2 }));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => parse(JSON.parse(localStorage.getItem('k') ?? 'null')), parse));
    expect(result.current[0]).toEqual({ n: 2 });
    await waitFor(() => expect(result.current[0]).toEqual({ n: 5 }));
    expect(localStorage.getItem('k')).toBe('{"n":5}');
    // The engine's own copy is not sent back.
    expect(calls()).toEqual(['GET /api/prefs/thing']);
    act(() => result.current[1]({ n: 6 }));
    act(() => result.current[1]({ n: 7 }));
    await waitFor(() => expect(calls()).toEqual(['GET /api/prefs/thing', 'PUT /api/prefs/thing {"n":7}']));
    expect(localStorage.getItem('k')).toBe('{"n":7}');
  });

  // 25 Dec. 2026: an analysis opened from a notification, before the engine had answered, never reached the chart.
  it("plays a change made before the engine's copy comes over that copy, and sends it", async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT' ? Promise.resolve(new Response(null, { status: 204 })) : new Promise<Response>((resolve) => (answer = resolve)))));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse));
    act(() => result.current[1](({ n }) => ({ n: n + 1 })));
    expect(result.current[0]).toEqual({ n: 1 });
    await act(async () => answer(json({ n: 5 })));
    await waitFor(() => expect(result.current[0]).toEqual({ n: 6 }));
    await waitFor(() => expect(calls()).toEqual(['GET /api/prefs/thing', 'PUT /api/prefs/thing {"n":6}']));
  });

  // The dev desk mounts each component twice (StrictMode): the second answer took the change off again.
  it('keeps that change when the engine is asked twice, as on the dev desk', async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT' ? Promise.resolve(new Response(null, { status: 204 })) : new Promise<Response>((resolve) => answers.push(resolve)))));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse), { wrapper: StrictMode });
    expect(answers).toHaveLength(2);
    act(() => result.current[1](({ n }) => ({ n: n + 1 })));
    await act(async () => answers[0]!(json({ n: 5 })));
    await waitFor(() => expect(result.current[0].n).toBeGreaterThanOrEqual(6));
    const kept = result.current[0];
    await act(async () => answers[1]!(json({ n: 5 })));
    expect(result.current[0]).toEqual(kept);
    await waitFor(() => expect(calls()).toContain(`PUT /api/prefs/thing ${JSON.stringify(kept)}`));
  });

  it('sends that change when the preference is a mere text, the same once played over the copy', async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT' ? Promise.resolve(new Response(null, { status: 204 })) : new Promise<Response>((resolve) => (answer = resolve)))));
    const { result } = renderHook(() => useRemotePrefs<string>('thing', 'k', () => '', String));
    act(() => result.current[1]('Wait.'));
    await act(async () => answer(json('Hurry.')));
    expect(result.current[0]).toBe('Wait.');
    await waitFor(() => expect(calls()).toContain('PUT /api/prefs/thing "Wait."'));
  });

  it('keeps a change made while the page, back to the front, was reading the engine again', async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT' ? Promise.resolve(new Response(null, { status: 204 })) : new Promise<Response>((resolve) => answers.push(resolve)))));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse));
    await act(async () => answers[0]!(json({ n: 5 })));
    await waitFor(() => expect(result.current[0]).toEqual({ n: 5 }));
    act(() => void window.dispatchEvent(new Event('focus')));
    act(() => result.current[1]({ n: 6 }));
    await act(async () => answers[1]!(json({ n: 9 })));
    expect(result.current[0]).toEqual({ n: 6 });
    await waitFor(() => expect(calls()).toContain('PUT /api/prefs/thing {"n":6}'));
  });

  it('does not play again, over what another page wrote, a change that changed nothing', async () => {
    let engine = 5;
    let stale = false;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json({ n: engine });
      if (stale) {
        stale = false;
        return json({ error: 'Written since.' }, 409);
      }
      engine = (JSON.parse(init.body as string) as Pref).n;
      return new Response(null, { status: 204 });
    }));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse));
    await waitFor(() => expect(result.current[0]).toEqual({ n: 5 }));
    await act(async () => result.current[1]({ n: 5 }));
    [engine, stale] = [8, true];
    act(() => result.current[1](({ n }) => ({ n: n + 1 })));
    await waitFor(() => expect(engine).toBe(9));
    expect(result.current[0]).toEqual({ n: 9 });
  });

  it('writes over the copy it knows, even when another holder on the page changed it first', async () => {
    const answers: ((response: Response) => void)[] = [];
    const tagged = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', etag: '"one"' } });
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method === 'PUT' ? Promise.resolve(new Response(null, { status: 204, headers: { etag: '"two"' } })) : new Promise<Response>((resolve) => answers.push(resolve)))));
    const useThing = () => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse);
    const first = renderHook(useThing);
    const second = renderHook(useThing);
    act(() => first.result.current[1]({ n: 6 }));
    await act(async () => answers[0]!(tagged({ n: 5 })));
    await waitFor(() => expect(second.result.current[0]).toEqual({ n: 6 }));
    await act(async () => answers[1]!(tagged({ n: 5 })));
    expect(second.result.current[0]).toEqual({ n: 6 });
    act(() => second.result.current[1]({ n: 7 }));
    const puts = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.map(([, init]) => init as RequestInit | undefined).filter((init) => init?.method === 'PUT');
    await waitFor(() => expect(puts().map((init) => init!.body)).toContain('{"n":7}'));
    expect(puts().find((init) => init!.body === '{"n":7}')!.headers).toMatchObject({ 'if-match': '"one"' });
  });

  it('gives a change at once to the other holders of the same preference on the page, which do not send it again', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'PUT' ? new Response(null, { status: 204 }) : json({ n: 1 }))));
    const useThing = () => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse);
    const settings = renderHook(useThing);
    const chart = renderHook(useThing);
    await waitFor(() => expect(chart.result.current[0]).toEqual({ n: 1 }));
    await waitFor(() => expect(settings.result.current[0]).toEqual({ n: 1 }));
    act(() => settings.result.current[1]({ n: 4 }));
    expect(chart.result.current[0]).toEqual({ n: 4 });
    await waitFor(() => expect(calls().filter((call) => call.startsWith('PUT'))).toEqual(['PUT /api/prefs/thing {"n":4}']));
  });

  it("seeds the engine with the browser's copy when it holds none", async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'PUT' ? new Response(null, { status: 204 }) : json({ error: 'No preference under this name.' }, 404))));
    localStorage.setItem('k', JSON.stringify({ n: 3 }));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => parse(JSON.parse(localStorage.getItem('k') ?? 'null')), parse));
    await waitFor(() => expect(calls()).toEqual(['GET /api/prefs/thing', 'PUT /api/prefs/thing {"n":3}']));
    expect(result.current[0]).toEqual({ n: 3 });
  });

  it("plays its own change over the engine's copy when another page wrote since, and reads again when it comes to the front", async () => {
    let stored: Pref = { n: 5 };
    let tag = '"1"';
    const puts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          puts.push(`${(init.headers as Record<string, string>)['if-match']} ${init.body as string}`);
          if ((init.headers as Record<string, string>)['if-match'] !== tag) return json({ error: 'stale' }, 409);
          stored = JSON.parse(init.body as string) as Pref;
          tag = `"${Number(tag.replace(/"/g, '')) + 1}"`;
          return new Response(null, { status: 204, headers: { etag: tag } });
        }
        return new Response(JSON.stringify(stored), { status: 200, headers: { 'content-type': 'application/json', etag: tag } });
      }),
    );
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 0 }), parse));
    await waitFor(() => expect(result.current[0]).toEqual({ n: 5 }));
    // Another page wrote 8 under a new tag: this page's change, a function of the value, is played over 8, not over 5.
    stored = { n: 8 };
    tag = '"9"';
    act(() => result.current[1]((current) => ({ n: current.n + 100 })));
    await waitFor(() => expect(stored).toEqual({ n: 108 }));
    expect(result.current[0]).toEqual({ n: 108 });
    expect(puts).toEqual(['"1" {"n":105}', '"9" {"n":108}']);
    // Back to the front with nothing pending: the engine's copy is read again.
    stored = { n: 11 };
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(result.current[0]).toEqual({ n: 11 }));
    // Two changes in a row go one after the other, the second under the tag the first brought back.
    act(() => result.current[1]({ n: 12 }));
    await waitFor(() => expect(stored).toEqual({ n: 12 }));
    act(() => result.current[1]({ n: 13 }));
    await waitFor(() => expect(stored).toEqual({ n: 13 }));
    expect(puts.slice(2)).toEqual(['"10" {"n":12}', '"11" {"n":13}']);
  });

  it('keeps working on the browser alone while the engine is away', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    const { result } = renderHook(() => useRemotePrefs<Pref>('thing', 'k', () => ({ n: 1 }), parse));
    await waitFor(() => expect(calls()).toEqual(['GET /api/prefs/thing']));
    act(() => result.current[1]({ n: 9 }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls()).toEqual(['GET /api/prefs/thing']);
    expect(localStorage.getItem('k')).toBe('{"n":9}');
  });
});
