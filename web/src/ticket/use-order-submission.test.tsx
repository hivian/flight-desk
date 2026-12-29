// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { airbusOrder } from '../../../shared/test-fixtures.ts';
import { useOrderSubmission } from './use-order-submission.ts';

// The money path of the page: an order sent once, its fate kept across a reload while unknown, resent under the same
// key, never twice at once.
const PENDING_KEY = 'flight-desk.pending-order';
const { clientOrderId: _key, ...draft } = airbusOrder();
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('order submission', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('sends an order once, says it was placed, and keeps nothing pending', async () => {
    const fetch = vi.fn(async () => answer(200, { brokerOrderId: '42', checks: [], replayed: false, journalWarning: 'journal full' }));
    vi.stubGlobal('fetch', fetch);
    const { result } = renderHook(() => useOrderSubmission());
    let sent = false;
    await act(async () => {
      sent = await result.current.send(draft);
    });
    expect(sent).toBe(true);
    expect(result.current.status).toEqual({ kind: 'sent', request: { ...draft, clientOrderId: expect.any(String) }, message: 'Buy order sent: order 42.', warning: 'journal full' });
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
    act(() => result.current.dismiss());
    expect(result.current.status).toEqual({ kind: 'idle' });
  });

  it('says a refusal, and keeps an order of unknown fate, resent under the same key, then abandoned', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(409, { error: "IBKR is disconnected: the order was not sent." })));
    const { result } = renderHook(() => useOrderSubmission());
    await act(async () => void (await result.current.send(draft)));
    expect(result.current.status).toEqual({ kind: 'rejected', message: "IBKR is disconnected: the order was not sent." });

    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    await act(async () => void (await result.current.send(draft)));
    expect(result.current.status.kind).toBe('unknown');
    expect(result.current.busy).toBe(true);
    const pending = JSON.parse(localStorage.getItem(PENDING_KEY)!);
    // Busy: a second send is refused while the first one's fate is unknown.
    expect(await result.current.send(draft)).toBe(false);

    const resent = vi.fn(async (_url: string, _init: RequestInit) => answer(200, { brokerOrderId: '43', checks: [], replayed: true }));
    vi.stubGlobal('fetch', resent);
    await act(async () => void (await result.current.resend()));
    expect(JSON.parse(resent.mock.calls[0]![1].body as string).clientOrderId).toBe(pending.clientOrderId);
    expect(result.current.status).toMatchObject({ kind: 'sent', message: 'Buy order sent: order 43, already recorded, no duplicate.' });
  });

  it('keeps an order unknown when its resend is refused for a reason that does not prove it is not placed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    const { result } = renderHook(() => useOrderSubmission());
    await act(async () => void (await result.current.send(draft)));
    vi.stubGlobal('fetch', vi.fn(async () => answer(409, { error: 'IBKR is disconnected.' })));
    await act(async () => void (await result.current.resend()));
    expect(result.current.status).toMatchObject({ kind: 'unknown', message: 'IBKR is disconnected.' });
    // Known not placed: let go.
    vi.stubGlobal('fetch', vi.fn(async () => answer(409, { error: 'IBKR refused.', notPlaced: true })));
    await act(async () => void (await result.current.resend()));
    expect(result.current.status).toEqual({ kind: 'rejected', message: 'IBKR refused.' });
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it('comes back after a reload on the order whose answer was lost, until it is abandoned', () => {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ ...draft, clientOrderId: crypto.randomUUID() }));
    const { result } = renderHook(() => useOrderSubmission());
    expect(result.current.status).toMatchObject({ kind: 'unknown', message: expect.stringMatching(/Interrupted before the engine answered: the order may have been sent\./) });
    act(() => result.current.abandon());
    expect(result.current.status).toEqual({ kind: 'idle' });
    expect(localStorage.getItem(PENDING_KEY)).toBeNull();
    // A damaged entry is no order.
    localStorage.setItem(PENDING_KEY, '{damaged');
    expect(renderHook(() => useOrderSubmission()).result.current.status).toEqual({ kind: 'idle' });
  });
});
