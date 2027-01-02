// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { Account } from '../../../shared/schemas.ts';
import { AccountSwitcher, pickAccount, pickedHere } from './AccountSwitcher.tsx';
import { StandInCaution } from './Caution.tsx';

// The window of IB Gateway has its own tests: here, only that it comes up beside its way out.
vi.mock('./GatewayScreen.tsx', () => ({ GatewayScreen: ({ aside }: { aside: React.ReactNode }) => <div data-testid="gateway">{aside}</div> }));

// An answer read at once: a real Response reads its body outside the fake clock.
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, url: '', json: async () => body }) as unknown as Response;
type Posted = { url: string; window?: string; body: { mode?: string; confirmLive?: boolean; stay?: boolean } };
// A login window's address, its id apart.
const parted = (url: string) => (url.startsWith(`${API.liveLogin}/`) ? { url: API.liveLogin, window: url.slice(API.liveLogin.length + 1) } : { url });
// The engine: what it answers to each switch asked and to the login window (its closing told by a DELETE, `gone`), and the
// session it tells meanwhile.
function engine(onPost: (posted: Posted) => Response | Promise<Response>, session: () => unknown = () => ({ mode: 'paper', switching: null })) {
  const posts: Posted[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const posted = { ...parted(url), body: JSON.parse(init.body as string) };
        posts.push(posted);
        return onPost(posted);
      }
      if (init?.method === 'DELETE') {
        const { url: closed, window } = parted(url);
        posts.push({ url: `gone ${closed}`, window, body: {} });
        return json(undefined, 204);
      }
      if (url === API.dataSettings) return json({ news: { configured: true, state: 'live', problem: null }, fundamentals: { configured: false } });
      const told = session();
      return told === null ? json({ error: 'off' }, 502) : json(told);
    }),
  );
  return posts;
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const pick = (name: RegExp) => fireEvent.click(screen.getByRole('menuitemradio', { name, hidden: true }));
const badge = () => screen.getByRole('button', { name: /Switch account/ }).textContent;
const NEEDS_LOGIN = () => json({ error: 'IBKR is waiting for your login.', needsLogin: true }, 409);
const modes = (posts: Posted[]) => posts.map((p) => [p.body.mode, p.body.confirmLive]);

// The page loaded again, as a phone short of memory does by itself: nothing on it closed properly, what the tab keeps left
// as it was.
const loadedAgain = () => {
  const kept = Object.entries(sessionStorage);
  cleanup();
  for (const [key, value] of kept) sessionStorage.setItem(key, value);
};

let reload: ReturnType<typeof vi.fn>;
beforeEach(() => {
  sessionStorage.clear();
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
    expect(badge()).toBe('Switching…');
    await settle(2000);
    expect([reload.mock.calls.length, pickedHere.account]).toEqual([0, 'sim']);
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('leaves alone the account the setup is opening, as the menu comes up behind it', async () => {
    engine(() => json({ switching: 'sim' }));
    pickedHere.account = 'live';
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    expect(pickedHere.account).toBe('live');
  });

  it('says why an account did not open, the desk still on the one it had', async () => {
    engine(() => json({ switching: 'sim' }), () => ({ mode: 'paper', switching: null, failure: 'Alpaca refuses these keys.' }));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Simulation/);
    await settle();
    await settle(1000);
    expect(screen.getByRole('alert').textContent).toContain('Alpaca refuses these keys.');
    // Given up here: the same account opened later comes from another device.
    expect([reload.mock.calls.length, pickedHere.account]).toEqual([0, null]);
    fireEvent.click(screen.getByRole('button', { name: 'Close the message' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(badge()).toBe('IBKR Demo account');
  });

  it('goes back to the live account from the banner, its lamp amber meanwhile, and keeps the paper one without loading the page again', async () => {
    const posts = engine(({ body }) => json({ switching: body.mode }), () => ({ mode: 'paper', switching: null }));
    const standIn = { mode: 'paper', simulated: false, connected: true, standIn: 'back' } as Account;
    render(<><AccountSwitcher mode="paper" connected standIn /><StandInCaution account={standIn} /></>);
    await settle();
    expect(screen.getByRole('button', { name: /Switch account/ }).querySelector('[data-lamp]')?.getAttribute('data-lamp')).toBe('amber');
    fireEvent.click(screen.getByRole('button', { name: 'Stay on demo' }));
    await settle(5000);
    expect([posts[0]!.body, badge(), reload.mock.calls.length]).toEqual([{ mode: 'paper', confirmLive: false, stay: true }, 'IBKR Demo account', 0]);
    fireEvent.click(screen.getByRole('button', { name: 'Back to live' }));
    await settle();
    expect([modes(posts).at(-1), badge()]).toEqual([['live', true], 'Switching…']);
    // The one under way is not asked twice.
    fireEvent.click(screen.getByRole('button', { name: 'Back to live' }));
    await settle();
    expect(posts).toHaveLength(2);
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
    cleanup();
    // Cut off too: kept all the same, at once.
    render(<><AccountSwitcher mode="paper" connected={false} standIn /><StandInCaution account={{ ...standIn, connected: false }} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Stay on demo' }));
    await settle(5000);
    expect([posts.at(-1)!.body.stay, badge(), reload.mock.calls.length]).toEqual([true, 'Disconnected', 1]);
    // Reconnected from its own caution, it is opened anew, nothing said of staying.
    pickAccount('paper');
    await settle();
    expect([posts.at(-1)!.body, badge()]).toEqual([{ mode: 'paper', confirmLive: false }, 'Switching…']);
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(2);
    cleanup();
    render(<AccountSwitcher mode="paper" connected />);
    expect(screen.getByRole('button', { name: /Switch account/ }).querySelector('[data-lamp]')?.getAttribute('data-lamp')).not.toBe('amber');
  });

  const GONE = `gone ${API.liveLogin}`;
  const asks = (posts: Posted[]) => posts.filter((posted) => posted.url === API.liveLogin).length;
  const switches = (posts: Posted[]) => modes(posts.filter((posted) => posted.url === API.accountSwitch));

  it('brings up the login window when IBKR asks for it, and opens the account once the trader is in, the window gone', async () => {
    let answer = NEEDS_LOGIN;
    const posts = engine(({ url }) => (url === API.liveLogin ? answer() : asks(posts) ? json({ switching: 'live' }) : NEEDS_LOGIN()), () => ({ mode: 'live', switching: null }));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    expect(screen.queryByTestId('gateway')).toBeNull();
    pick(/Live account/);
    await settle();
    expect(screen.getByTestId('gateway')).toBeTruthy();
    await settle(3000);
    expect(screen.queryByRole('status')).toBeNull();
    // Let in, the account still opening: said in the window, which stays; the desk has not moved.
    answer = () => json({ ready: false });
    await settle(3000);
    expect(screen.getByRole('status', { hidden: true }).textContent).toContain('Logged in: switching to live…');
    expect(badge()).toBe('IBKR Demo account');
    expect(switches(posts)).toHaveLength(1);
    // What stopped it is said there, and it is asked again.
    answer = () => json({ error: 'IBKR reports a demo account on the live account’s port.' }, 409);
    await settle(3000);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByTestId('gateway').textContent).toContain('IBKR reports a demo account');
    answer = () => json({ ready: true });
    await settle(3000);
    expect(screen.queryByTestId('gateway')).toBeNull();
    expect(badge()).toBe('Switching…');
    expect(screen.queryByRole('alert')).toBeNull();
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(switches(posts)).toEqual([['live', true], ['live', true]]);
    // Opened, not given up; asked no more.
    expect(posts.some((posted) => posted.url === GONE)).toBe(false);
    const asked = asks(posts);
    await settle(10_000);
    expect(asks(posts)).toBe(asked);
  });

  // The account the desk is on makes no difference: it never moves.
  it.each([
    { from: 'the demo account', mode: 'paper' as const, connected: true, entry: /^IBKR Live account/ },
    { from: 'the Simulation', mode: 'sim' as const, connected: true, entry: /^IBKR Live account/ },
    { from: 'the live account logged out', mode: 'live' as const, connected: false, entry: /^Reconnect the live account/ },
  ])('opens nothing from $from when the window is closed while IBKR lets the trader in, and tells the engine', async ({ mode, connected, entry }) => {
    for (const answered of [{ ready: true }, { ready: false }]) {
      const answers: ((response: Response) => void)[] = [];
      const posts = engine(({ url }) => (url === API.liveLogin ? new Promise<Response>((resolve) => answers.push(resolve)) : NEEDS_LOGIN()), () => ({ mode, switching: null }));
      render(<AccountSwitcher mode={mode} connected={connected} />);
      await settle();
      const before = badge();
      pick(entry);
      await settle();
      await settle(3000);
      expect(answers).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByTestId('gateway')).toBeNull();
      answers[0]!(json(answered));
      await settle(10_000);
      expect(posts.map((posted) => posted.url)).toEqual([API.accountSwitch, API.liveLogin, GONE]);
      expect(badge()).toBe(before);
      expect(reload).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('asks nothing more once the login window is closed with no try under way, the engine out of reach or not', async () => {
    const posts = engine(NEEDS_LOGIN);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('fetch failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settle(10_000);
    expect(modes(posts)).toEqual([['live', true]]);
    expect(badge()).toBe('IBKR Demo account');
  });

  it('names each opening of the login window, the one closed told apart from the next, on a page in plain HTTP too', async () => {
    // A desk opened by its address on the network: the browser gives no randomUUID there.
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const posts = engine(NEEDS_LOGIN);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    for (let opening = 0; opening < 2; opening++) {
      pick(/Live account/);
      await settle();
      await settle(6000);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await settle();
    }
    const windows = (url: string) => posts.filter((posted) => posted.url === url).map((posted) => posted.window);
    const [first, second] = windows(GONE);
    expect(windows(API.liveLogin)).toEqual([first, first, second, second]);
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('brings the login window back when the page is loaded again, the same one for the engine, and goes on to the account', async () => {
    let answer = NEEDS_LOGIN;
    const posts = engine(({ url }) => (url === API.liveLogin ? answer() : asks(posts) > 2 ? json({ switching: 'live' }) : NEEDS_LOGIN()), () => ({ mode: 'live', switching: null }));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    await settle(6000);
    loadedAgain();
    posts.length = 0;
    // Away for the code, for less than the engine waits.
    await settle(100_000);
    render(<AccountSwitcher mode="paper" connected />);
    expect(screen.getByTestId('gateway')).toBeTruthy();
    await settle(6000);
    answer = () => json({ ready: true });
    await settle(3000);
    const [first] = posts;
    expect(posts.map(({ url, window }) => [url, window])).toEqual([...Array(3).fill([API.liveLogin, first!.window]), [API.accountSwitch, undefined]]);
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
    // Opened: the next page brings nothing up.
    loadedAgain();
    render(<AccountSwitcher mode="live" connected />);
    expect(screen.queryByTestId('gateway')).toBeNull();
  });

  it('names its window the same after a new load, for Cancel to give up the one login there is', async () => {
    const posts = engine(NEEDS_LOGIN);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    await settle(3000);
    loadedAgain();
    render(<AccountSwitcher mode="paper" connected />);
    await settle(3000);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const named = posts.filter((posted) => posted.window).map((posted) => posted.window);
    expect(new Set(named).size).toBe(1);
    expect(posts.at(-1)!.url).toBe(GONE);
  });

  it.each(['closed on purpose', 'left for more than two minutes', 'of another tab', 'unreadable'])('brings no login window back on a new load: %s', async (gone) => {
    engine(NEEDS_LOGIN);
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    await settle(3000);
    if (gone === 'closed on purpose') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    loadedAgain();
    if (gone === 'left for more than two minutes') await settle(120_000);
    if (gone === 'of another tab') sessionStorage.clear();
    if (gone === 'unreadable') for (const key of Object.keys(sessionStorage)) sessionStorage.setItem(key, '{');
    render(<AccountSwitcher mode="paper" connected />);
    await settle(3000);
    expect(screen.queryByTestId('gateway')).toBeNull();
  });

  it('logs in all the same in a browser that keeps nothing', async () => {
    const refuses = () => {
      throw new DOMException('refused', 'SecurityError');
    };
    vi.stubGlobal('sessionStorage', { getItem: refuses, setItem: refuses, removeItem: refuses });
    const posts = engine(({ url }) => (url === API.liveLogin ? json({ ready: true }) : asks(posts) ? json({ switching: 'live' }) : NEEDS_LOGIN()), () => ({ mode: 'live', switching: null }));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    expect(screen.getByTestId('gateway')).toBeTruthy();
    await settle(3000);
    await settle(1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('takes what the login window said away with it', async () => {
    engine(({ url }) => (url === API.liveLogin ? json({ error: 'The previous live session is still closing.' }, 409) : NEEDS_LOGIN()));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    await settle(3000);
    expect(screen.getByTestId('gateway').textContent).toContain('still closing');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(screen.queryByText(/still closing/)).toBeNull();
    expect(badge()).toBe('IBKR Demo account');
  });

  it('asks for the login again when IBKR closed the session before the account could open', async () => {
    const posts = engine(({ url }) => (url === API.liveLogin ? json({ ready: true }) : NEEDS_LOGIN()));
    render(<AccountSwitcher mode="paper" connected />);
    await settle();
    pick(/Live account/);
    await settle();
    await settle(3000);
    expect(switches(posts)).toHaveLength(2);
    expect(screen.getByTestId('gateway')).toBeTruthy();
    expect(badge()).toBe('IBKR Demo account');
  });

  it('closes the IBKR session, and says when it could not', async () => {
    let refused = false;
    const posts = engine(() => (refused ? json({ error: 'No IBKR session to close.' }, 409) : json({})));
    const { rerender } = render(<AccountSwitcher mode="live" connected />);
    await settle();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log out', hidden: true }));
    await settle();
    expect(posts.map((p) => p.url)).toEqual([API.accountLogout]);
    refused = true;
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log out', hidden: true }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('No IBKR session to close.');
    // No session to close on the Simulation.
    rerender(<AccountSwitcher mode="sim" connected />);
    expect(screen.queryByRole('menuitem', { name: 'Log out', hidden: true })).toBeNull();
  });
});
