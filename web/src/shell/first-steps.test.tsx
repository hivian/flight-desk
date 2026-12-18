// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIRST_STEPS, useFirstSteps } from './first-steps.ts';
import { FirstSteps } from './FirstSteps.tsx';

const engineHoldsNothing = () =>
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'PUT' ? new Response(null, { status: 204 }) : new Response('{}', { status: 404 }))));

describe('first steps', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('ticks each step once, hides the guide when all are done or on its button, and brings it back on reset', () => {
    engineHoldsNothing();
    const { result } = renderHook(useFirstSteps);
    expect(result.current.hidden).toBe(false);
    act(() => result.current.mark('order'));
    act(() => result.current.mark('order'));
    expect([...result.current.done]).toEqual(['order']);
    for (const step of FIRST_STEPS) act(() => result.current.mark(step));
    expect(result.current.hidden).toBe(true);
    act(() => result.current.reset());
    expect(result.current.hidden).toBe(false);
    act(() => result.current.hide());
    expect(result.current.hidden).toBe(true);
  });

  it('shows the account it runs on, the count, and a shortcut for the steps not done', () => {
    engineHoldsNothing();
    const open = vi.fn();
    const { result } = renderHook(useFirstSteps);
    act(() => result.current.mark('stock'));
    render(<FirstSteps steps={result.current} account="sim" actions={{ plan: open }} />);
    expect(screen.getByText(/rien ne part chez IBKR/)).toBeTruthy();
    expect(screen.getByText('1 sur 5')).toBeTruthy();
    act(() => screen.getByRole('button', { name: 'Ouvrir le ticket' }).click());
    expect(open).toHaveBeenCalledOnce();
  });
});
