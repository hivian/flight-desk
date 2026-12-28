// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { LoginState } from '../../../shared/schemas.ts';
import { codeKeys, GatewayScreen, loginKeys, MODIFIERS_UP } from './GatewayScreen.tsx';

// noVNC as the window uses it: what is typed at the gateway, kept in order; the stream opened and dropped by the test.
const vnc = vi.hoisted(() => ({ windows: [] as { url: string; password: string; keys: unknown[][]; closed: boolean; fire: (event: string) => void }[] }));
vi.mock('@novnc/novnc', () => ({
  default: class {
    seen: (typeof vnc.windows)[number];
    constructor(_target: Element, url: string, options: { credentials: { password: string } }) {
      const listeners = new Map<string, () => void>();
      this.addEventListener = (event, listener) => void listeners.set(event, listener);
      this.seen = { url, password: options.credentials.password, keys: [], closed: false, fire: (event) => listeners.get(event)?.() };
      vnc.windows.push(this.seen);
    }
    addEventListener: (event: string, listener: () => void) => void;
    sendKey(...key: unknown[]) {
      this.seen.keys.push(key);
    }
    focus() {}
    disconnect() {
      this.seen.closed = true;
    }
  },
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// What the engine reads in the gateway's log, moved on by the test; null, the engine out of reach.
let told: LoginState | null;
const says = (step: LoginState['step'], mark = `${step}`) => (told = { step, mark });
const engine = (answer: () => Response) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === API.gatewayScreenPassword) return answer();
      if (url !== API.liveLogin) return json({ error: 'unknown' }, 404);
      if (!told) throw new TypeError('fetch failed');
      return json(told);
    }),
  );
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const opened = async () => {
  engine(() => json({ password: 'vnc-secret' }));
  const view = render(<GatewayScreen aside={<p>Beside</p>} />);
  await vi.waitFor(() => expect(vnc.windows).toHaveLength(1));
  act(() => vnc.windows[0]!.fire('connect'));
  await settle(10);
  return view;
};
// The page left for another app, then back on it.
const away = (hidden: boolean) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
};
const typedIn = (index = 0) => vnc.windows[index]!.keys;
// The keys as noVNC takes them: pressed and released, or one of the two.
const sent = (keys: (number | string | boolean | null | undefined)[][]) => [...MODIFIERS_UP, ...keys.map(([key, code, down]) => (down === undefined ? [key, code] : [key, code, down]))];
const button = (name: string) => screen.queryByRole('button', { name });
const UNKNOWN = 'The desk cannot tell what this window is waiting for, so it types nothing. Type in it yourself, or cancel and pick the live account again.';
const codeField = () => screen.getByLabelText('Security code') as HTMLInputElement;
const login = (user: string, password: string) => {
  fireEvent.change(screen.getByLabelText('IBKR username'), { target: { value: user } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
};

beforeEach(() => {
  vnc.windows.length = 0;
  says('login');
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the login window of IB Gateway', () => {
  it('opens on the password the engine gives, types the login into the gateway, and keeps no password on the page', async () => {
    const view = await opened();
    expect(vnc.windows[0]).toMatchObject({ url: `ws://${location.host}${API.gatewayScreen}`, password: 'vnc-secret' });
    login('trader1', 'Pa$s');
    // Touched twice: sent once.
    fireEvent.click(button('Log in')!);
    await settle(2000);
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
    // The shortcut's keys released first, then the login key by key: a capital under Shift, the fields over what they held.
    expect(typedIn()).toEqual(sent(loginKeys('trader1', 'Pa$s')));
    // Sent, the fields leave until the window moves.
    expect(button('Log in')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/IBKR is checking this login\./);
    view.unmount();
    expect(vnc.windows[0]!.closed).toBe(true);
  });

  it('types nothing of a login the gateway’s keyboard cannot take, and says why', async () => {
    await opened();
    login('trader1', 'passwörd');
    await settle(2000);
    expect(typedIn()).toEqual([]);
    expect(screen.getByText(/Login not sent\./).textContent).toMatch(/IB Gateway only accepts unaccented letters, digits and US keyboard symbols\./);
  });

  it('types a paste, its line end left out, and refuses one with an accent', async () => {
    const { container } = await opened();
    const box = container.querySelector('textarea')!;
    // The shortcut in the window sends the browser's paste to the hidden field.
    fireEvent.keyDown(screen.getByLabelText('IB Gateway window'), { key: 'v', metaKey: true });
    expect(document.activeElement).toBe(box);
    const paste = (text: string) => fireEvent.paste(box, { clipboardData: { getData: () => text } });
    paste('482913\r\n');
    await settle(1000);
    expect(vnc.windows[0]!.keys.slice(MODIFIERS_UP.length).map(([key]) => String.fromCodePoint(key as number)).join('')).toBe('482913');
    vnc.windows[0]!.keys.length = 0;
    paste('é');
    await settle(1000);
    expect(vnc.windows[0]!.keys).toEqual([]);
    expect(screen.getByText(/Paste refused\./)).toBeTruthy();
  });

  it('shows the field of what the window waits for, the code typed over what it held then sent, its spaces left out', async () => {
    await opened();
    expect(button('Send code')).toBeNull();
    says('code');
    await settle(2000);
    expect(button('Log in')).toBeNull();
    // Digits on a phone's keyboard, the code offered by its messages.
    expect([codeField().inputMode, codeField().autocomplete]).toEqual(['numeric', 'one-time-code']);
    expect(screen.getByRole('status').textContent).toBe('Enter your IBKR security code. If IBKR Mobile asks you to approve the login, approve it there: nothing to type here.');
    fireEvent.change(codeField(), { target: { value: ' 482 913\u00a0' } });
    fireEvent.click(button('Send code')!);
    fireEvent.click(button('Send code')!);
    await settle(1000);
    expect(typedIn()).toEqual(sent(codeKeys('482913')));
    // Not kept, and not asked again while IBKR answers.
    expect(document.querySelector<HTMLInputElement>('[name=code]')!.value).toBe('');
    expect(button('Send code')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Code typed. If the window still shows it, press OK there.');
    says('checking');
    await settle(2000);
    expect(screen.getByRole('status').textContent).toMatch(/IBKR is checking this login\./);
    says('in');
    await settle(2000);
    expect(screen.getByRole('status').textContent).toBe('IBKR accepted this login.');
    expect([button('Log in'), button('Send code')]).toEqual([null, null]);
  });

  it('sends nothing that is not a code', async () => {
    says('code');
    await opened();
    fireEvent.change(codeField(), { target: { value: 'trader1' } });
    fireEvent.click(button('Send code')!);
    await settle(1000);
    expect(typedIn()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Code not sent: a security code has digits only.');
    expect(codeField().value).toBe('trader1');
    // Approved in IBKR Mobile meanwhile: what was said of the code says nothing any more.
    says('checking');
    await settle(2000);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // The page asks every two seconds: the window may have moved since, a username then typed where a code is waited for.
  it.each([
    { shown: 'login', now: 'code' },
    { shown: 'login', now: null },
    { shown: 'code', now: 'login' },
    { shown: 'code', now: 'refused' },
  ] as const)('types nothing when the window waits for something else since: $shown on the page, $now in the window', async ({ shown, now }) => {
    says(shown);
    await opened();
    says(now);
    if (shown === 'login') login('trader1', 'secret');
    else {
      fireEvent.change(codeField(), { target: { value: '482913' } });
      fireEvent.click(button('Send code')!);
    }
    await settle(1000);
    expect(typedIn()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Nothing was typed: the window waits for something else now.');
    expect([button('Log in') !== null, button('Send code') !== null]).toEqual([now === ('login' as string), now === 'code']);
  });

  it('types nothing it cannot check, and leaves the fields as they are', async () => {
    says('code');
    await opened();
    fireEvent.change(codeField(), { target: { value: '482913' } });
    told = null;
    fireEvent.click(button('Send code')!);
    await settle(1000);
    expect(typedIn()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Nothing was typed. The engine is not answering.');
    expect(codeField().value).toBe('482913');
  });

  it('offers no field while it cannot tell what the window waits for, and says so', async () => {
    says(null);
    await opened();
    expect([button('Log in'), button('Send code')]).toEqual([null, null]);
    expect(screen.getByRole('status').textContent).toBe(UNKNOWN);
    cleanup();
    vnc.windows.length = 0;
    // Nor when the engine has not answered once.
    told = null;
    await opened();
    expect([button('Log in'), button('Send code')]).toEqual([null, null]);
    expect(screen.getByRole('status').textContent).toBe(UNKNOWN);
    says('login');
    await settle(2000);
    expect(button('Log in')).toBeTruthy();
  });

  it('keeps to the last question asked, whatever answer comes late', async () => {
    await opened();
    const late: ((answer: Response) => void)[] = [];
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => late.push(resolve)));
    await settle(2000);
    says('code');
    await settle(2000);
    expect(button('Send code')).toBeTruthy();
    late[0]!(json({ step: 'login', mark: 'login' }));
    await settle(10);
    expect([button('Log in'), button('Send code') !== null]).toEqual([null, true]);
  });

  it('says a code was refused, with no field until the gateway is back at its login', async () => {
    says('code');
    await opened();
    fireEvent.change(codeField(), { target: { value: '000000' } });
    fireEvent.click(button('Send code')!);
    await settle(1000);
    says('refused');
    await settle(2000);
    const restarts = 'The window restarts by itself in about a minute. Then log in again, with a new code.';
    expect(screen.getByRole('status').textContent).toBe(`IBKR refused this code. ${restarts}`);
    await settle(60_000);
    expect([button('Log in'), button('Send code')]).toEqual([null, null]);
    expect(screen.getByRole('status').textContent).toBe(`IBKR refused this code. ${restarts}`);
    says('login');
    await settle(2000);
    expect(button('Log in')).toBeTruthy();
    // The next code starts from an empty field.
    says('code');
    await settle(2000);
    expect(codeField().value).toBe('');
    cleanup();
    // Refused with no code typed here: denied in IBKR Mobile, or left too long.
    says('refused');
    vnc.windows.length = 0;
    await opened();
    expect(screen.getByRole('status').textContent).toBe(`IBKR did not take this login. ${restarts}`);
  });

  it('gives the fields back when nothing came of what was typed: at once if the window moved, or after half a minute', async () => {
    await opened();
    login('trader1', 'wrong');
    await settle(4000);
    expect(button('Log in')).toBeNull();
    // A wrong password: IB Gateway's message over its login window, then that window again. The username is still there.
    says('message');
    await settle(2000);
    expect(screen.getByRole('status').textContent).toBe('IB Gateway shows a message. Read it, then press OK in the window to log in again.');
    expect(button('Log in')).toBeNull();
    says('login', 'message closed');
    await settle(2000);
    expect(button('Log in')).toBeTruthy();
    expect((screen.getByLabelText('IBKR username') as HTMLInputElement).value).toBe('trader1');
    login('trader1', 'right');
    await settle(1000);
    await settle(28_000);
    expect(button('Log in')).toBeNull();
    await settle(3000);
    expect(button('Log in')).toBeTruthy();
  });

  it('opens again by itself after the gateway restarts, counting down, what the fields hold kept', async () => {
    says('code');
    await opened();
    fireEvent.change(codeField(), { target: { value: '482' } });
    act(() => vnc.windows[0]!.fire('disconnect'));
    expect(screen.getByText(/IB Gateway window closed.*Retrying in 3 s\./)).toBeTruthy();
    expect(codeField().value).toBe('482');
    fireEvent.change(codeField(), { target: { value: '482913' } });
    // Sent meanwhile, it waits for the window, then goes to the new one.
    fireEvent.click(button('Send code')!);
    await settle(3000);
    expect(vnc.windows).toHaveLength(2);
    act(() => vnc.windows[1]!.fire('connect'));
    await settle(1000);
    expect(typedIn(0)).toEqual([]);
    expect(typedIn(1)).toEqual(sent(codeKeys('482913')));
  });

  it('types nothing in a window that does not come back', async () => {
    says('code');
    await opened();
    fireEvent.change(codeField(), { target: { value: '482913' } });
    act(() => vnc.windows[0]!.fire('disconnect'));
    fireEvent.click(button('Send code')!);
    await settle(11_000);
    expect(vnc.windows.flatMap((each) => each.keys)).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Nothing was typed: the window is not open yet. Try again in a moment.');
    expect(codeField().value).toBe('482913');
  });

  it('is ready at once when the page comes back from another app, its stream opened again and its field as it was', async () => {
    says('login');
    await opened();
    says('code');
    away(true);
    expect(vnc.windows).toHaveLength(1);
    away(false);
    await settle(10);
    // A stream a phone froze may look open, dead: opened again whatever it says, the old one's end then ignored.
    expect(vnc.windows).toHaveLength(2);
    expect(vnc.windows[0]!.closed).toBe(true);
    act(() => vnc.windows[0]!.fire('disconnect'));
    act(() => vnc.windows[1]!.fire('connect'));
    fireEvent.change(codeField(), { target: { value: '48' } });
    away(true);
    act(() => vnc.windows[1]!.fire('disconnect'));
    away(false);
    act(() => vnc.windows[2]!.fire('connect'));
    await settle(5000);
    expect(vnc.windows).toHaveLength(3);
    expect(codeField().value).toBe('48');
  });

  it('says a file of the page is missing, not that the engine is down, and offers to load the page again', async () => {
    vi.doMock('@novnc/novnc', () => {
      throw new Error('gone');
    });
    vi.resetModules();
    const reload = vi.fn();
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', reload });
    engine(() => json({ password: 'vnc-secret' }));
    render(<GatewayScreen />);
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('A file of this page is missing'));
    expect(screen.queryByText(/engine is not answering/)).toBeNull();
    expect([button('Log in'), button('Send code')]).toEqual([null, null]);
    fireEvent.click(button('Reload')!);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('says why the engine opens no window', async () => {
    engine(() => json({ error: 'Set the desk’s password first.' }, 403));
    render(<GatewayScreen />);
    await vi.waitFor(() => expect(screen.getByText('Set the desk’s password first.')).toBeTruthy());
    expect(vnc.windows).toEqual([]);
  });
});
