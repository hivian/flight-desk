// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { AccountSwitcher } from './AccountSwitcher.tsx';
import { OPEN_SETTINGS } from './open-settings.ts';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
// The engine with Alpaca's keys set or not; every POST kept. The menu is a popover, closed: its entries read hidden.
function engine(alpacaKeys: boolean) {
  const posts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(init.body as string));
        return json({ switching: 'sim' });
      }
      if (url === API.dataSettings) return json({ news: { configured: alpacaKeys, state: alpacaKeys ? 'live' : 'off', problem: null }, fundamentals: { configured: false } });
      return json({ authenticated: true, mode: 'paper', switching: 'sim' });
    }),
  );
  return posts;
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const entries = () => screen.getAllByRole('menuitemradio', { hidden: true }).map((item) => item.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the account menu', () => {
  it('shortens its lamp on a phone, beside the stock and its report', async () => {
    engine(true);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { rerender } = render(<AccountSwitcher mode="live" connected />);
    await settle();
    const lamp = () => screen.getByRole('button', { name: 'Changer de compte' }).textContent;
    expect(lamp()).toBe('Réel');
    rerender(<AccountSwitcher mode="sim" connected />);
    expect(lamp()).toBe('Simu');
  });

  it('lists one Simulation, on Alpaca, which opens with its keys', async () => {
    const posts = engine(true);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    expect(entries()).toEqual(['Compte démoargent fictif', 'Compte réelargent réel', 'Simulationactions US, Alpaca, différé 15 min']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Simulation/, hidden: true }));
    await settle();
    expect(posts).toEqual([{ mode: 'sim', confirmLive: false }]);
  });

  it('without the keys, keeps the Simulation listed, saying it needs them, and leads to Réglages › Données', async () => {
    const posts = engine(false);
    const opened = vi.fn();
    window.addEventListener(OPEN_SETTINGS, opened);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    expect(entries()).toEqual(['Compte démoargent fictif', 'Compte réelargent réel', 'Simulationclés Alpaca gratuites requises']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Simulation/, hidden: true }));
    expect((opened.mock.calls[0]![0] as CustomEvent).detail).toBe('settings-data');
    expect(posts).toEqual([]);
    window.removeEventListener(OPEN_SETTINGS, opened);
  });

  it('names the Simulation alone while its stream runs (the quote tag tells the delay), and says when the stream is cut', async () => {
    engine(true);
    const feed = { source: 'alpaca' as const, state: 'live' as const, problem: null, streamed: 3, polled: 0, limit: 30 };
    const { rerender } = render(<AccountSwitcher mode="sim" connected feed={feed} />);
    await settle();
    const badge = () => screen.getByRole('button', { name: /Changer de compte/ }).textContent;
    expect(badge()).toBe('Simulation');
    rerender(<AccountSwitcher mode="sim" connected feed={{ ...feed, state: 'offline' }} />);
    expect(badge()).toBe('Simulationflux coupé');
  });

  it('with no account open, says so and offers the three', async () => {
    engine(false);
    render(<AccountSwitcher mode={null} connected={false} />);
    await settle();
    expect(screen.getByText('Aucun compte')).toBeTruthy();
    expect(entries()).toHaveLength(3);
    expect(screen.getAllByRole('menuitemradio', { hidden: true }).every((item) => item.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(screen.queryByRole('menuitem', { name: 'Se déconnecter', hidden: true })).toBeNull();
  });
});
