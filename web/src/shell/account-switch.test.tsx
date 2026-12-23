// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { AccountSwitcher } from './AccountSwitcher.tsx';

// The window of IB Gateway has its own tests: here, only that it comes up beside its way out.
vi.mock('./GatewayScreen.tsx', () => ({ GatewayScreen: ({ aside }: { aside: React.ReactNode }) => <div data-testid="gateway">{aside}</div> }));

// An answer read at once: a real Response reads its body outside the fake clock.
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, url: '', json: async () => body }) as unknown as Response;
type Posted = { url: string; body: { mode?: string; confirmLive?: boolean } };
// The engine: what it answers to each switch asked, and the session it tells meanwhile.
function engine(onPost: (posted: Posted) => Response | Promise<Response>, session: () => unknown = () => ({ mode: 'paper', switching: null })) {
  const posts: Posted[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const posted = { url, body: JSON.parse(init.body as string) };
        posts.push(posted);
        return onPost(posted);
      }
      if (url === API.dataSettings) return json({ news: { configured: true, state: 'live', problem: null }, fundamentals: { configured: false } });
      const told = session();
      return told === null ? json({ error: 'éteint' }, 502) : json(told);
    }),
  );
  return posts;
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const pick = (name: RegExp) => fireEvent.click(screen.getByRole('menuitemradio', { name, hidden: true }));
const badge = () => screen.getByRole('button', { name: /Changer de compte/ }).textContent;
const NEEDS_LOGIN = () => json({ error: 'IBKR attend ton identification.', needsLogin: true }, 409);
const modes = (posts: Posted[]) => posts.map((p) => [p.body.mode, p.body.confirmLive]);

let reload: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  reload = vi.fn();
  vi.stubGlobal('location', { href: window.location.href, reload });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('opening another account', () => {
  it('waits for the engine to swap, cut while it does, then starts the page over', async () => {
    const told: unknown[] = [null, { mode: 'paper', switching: 'sim' }, { mode: 'sim', switching: null }];
    engine(() => json({ switching: 'sim' }), () => told.shift());
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Simulation/);
    await settle();
    expect(badge()).toBe('Changement…');
    await settle(2000);
    expect(reload).not.toHaveBeenCalled();
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('says why an account did not open, the desk still on the one it had', async () => {
    engine(() => json({ switching: 'sim' }), () => ({ mode: 'paper', switching: null, failure: 'Alpaca refuse ces clés.' }));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Simulation/);
    await settle();
    await settle(1000);
    expect(screen.getByRole('alert').textContent).toContain('Alpaca refuse ces clés.');
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Fermer le message' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(badge()).toBe('Compte démo');
  });

  it('brings up the login window when IBKR asks for it, and goes through once the trader is in', async () => {
    let loggedIn = false;
    const posts = engine(() => (loggedIn ? json({ switching: 'live' }) : NEEDS_LOGIN()), () => ({ mode: 'live', switching: null }));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    expect(screen.queryByTestId('gateway')).toBeNull();
    pick(/Compte réel/);
    await settle();
    expect(screen.getByTestId('gateway')).toBeTruthy();
    await settle(3000);
    expect(reload).not.toHaveBeenCalled();
    loggedIn = true;
    await settle(3000);
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(new Set(modes(posts).map(String))).toEqual(new Set(['live,true']));
  });

  it('goes back to paper when the trader stays there while a try for the real account was going through', async () => {
    const answers: ((response: Response) => void)[] = [];
    let busy = 1;
    const posts = engine(
      ({ body }) => {
        if (body.mode === 'paper') return busy-- > 0 ? json({ error: 'Un changement est en cours.', busy: true }, 409) : json({ switching: 'paper' });
        // The first asks for the login; the next is held, as IBKR letting the trader in.
        return posts.length === 1 ? NEEDS_LOGIN() : new Promise<Response>((resolve) => answers.push(resolve));
      },
      () => ({ mode: 'paper', switching: 'paper' }),
    );
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Compte réel/);
    await settle();
    await settle(3000);
    expect(answers).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Rester en démo' }));
    expect(screen.queryByTestId('gateway')).toBeNull();
    answers[0]!(json({ switching: 'live' }));
    // Refused while the engine still swaps, asked again: the real account is not left open behind the trader's back.
    await settle(1000);
    await settle(1000);
    expect(modes(posts)).toEqual([['live', true], ['live', true], ['paper', false], ['paper', false]]);
    expect(badge()).toBe('Changement…');
  });

  it('asks nothing more once the login window is closed with no try under way', async () => {
    const posts = engine(NEEDS_LOGIN);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Compte réel/);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Rester en démo' }));
    await settle(10_000);
    expect(modes(posts)).toEqual([['live', true]]);
    expect(badge()).toBe('Compte démo');
  });

  it('closes the IBKR session, and says when it could not', async () => {
    let refused = false;
    const posts = engine(() => (refused ? json({ error: 'Aucune session IBKR à fermer.' }, 409) : json({})));
    const { rerender } = render(<AccountSwitcher mode="live" connected />);
    await settle();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Se déconnecter', hidden: true }));
    await settle();
    expect(posts.map((p) => p.url)).toEqual([API.accountLogout]);
    refused = true;
    fireEvent.click(screen.getByRole('menuitem', { name: 'Se déconnecter', hidden: true }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Aucune session IBKR à fermer.');
    // No session to close on the Simulation.
    rerender(<AccountSwitcher mode="sim" connected />);
    expect(screen.queryByRole('menuitem', { name: 'Se déconnecter', hidden: true })).toBeNull();
  });
});
