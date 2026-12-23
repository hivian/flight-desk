// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { GatewayScreen, loginKeys, MODIFIERS_UP } from './GatewayScreen.tsx';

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
const engine = (answer: () => Response) => vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === API.gatewayScreenPassword ? answer() : json({ error: 'inconnu' }, 404))));
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const opened = async () => {
  engine(() => json({ password: 'vnc-secret' }));
  const view = render(<GatewayScreen aside={<p>À côté</p>} />);
  await vi.waitFor(() => expect(vnc.windows).toHaveLength(1));
  act(() => vnc.windows[0]!.fire('connect'));
  return view;
};
const login = (user: string, password: string) => {
  fireEvent.change(screen.getByLabelText('Identifiant IBKR'), { target: { value: user } });
  fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
};

beforeEach(() => {
  vnc.windows.length = 0;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the login window of IB Gateway', () => {
  it('opens on the password the engine gives, types the login into the gateway, and keeps no password on the page', async () => {
    const view = await opened();
    expect(vnc.windows[0]).toMatchObject({ url: `ws://${location.host}${API.gatewayScreen}`, password: 'vnc-secret' });
    login('trader1', 'Pa$s');
    expect((screen.getByLabelText('Mot de passe') as HTMLInputElement).value).toBe('');
    await settle(2000);
    // The shortcut's keys released first, then the login key by key: a capital under Shift, the fields over what they held.
    const { keys } = vnc.windows[0]!;
    expect(keys).toEqual([...MODIFIERS_UP, ...loginKeys('trader1', 'Pa$s').map(([key, code, down]) => (down === undefined ? [key, code] : [key, code, down]))]);
    view.unmount();
    expect(vnc.windows[0]!.closed).toBe(true);
  });

  it('types nothing of a login the gateway’s keyboard cannot take, and says why', async () => {
    await opened();
    login('trader1', 'motdepassé');
    await settle(2000);
    expect(vnc.windows[0]!.keys).toEqual([]);
    expect(screen.getByText(/Identifiants non envoyés/).textContent).toMatch(/lettres sans accent/);
  });

  it('types a paste, its line end left out, and refuses one with an accent', async () => {
    const { container } = await opened();
    const box = container.querySelector('textarea')!;
    // The shortcut in the window sends the browser's paste to the hidden field.
    fireEvent.keyDown(screen.getByLabelText('Fenêtre IB Gateway'), { key: 'v', metaKey: true });
    expect(document.activeElement).toBe(box);
    const paste = (text: string) => fireEvent.paste(box, { clipboardData: { getData: () => text } });
    paste('482913\r\n');
    await settle(1000);
    expect(vnc.windows[0]!.keys.slice(MODIFIERS_UP.length).map(([key]) => String.fromCodePoint(key as number)).join('')).toBe('482913');
    vnc.windows[0]!.keys.length = 0;
    paste('é');
    await settle(1000);
    expect(vnc.windows[0]!.keys).toEqual([]);
    expect(screen.getByText(/Collage refusé/)).toBeTruthy();
  });

  it('opens again by itself after the gateway restarts, counting down', async () => {
    await opened();
    act(() => vnc.windows[0]!.fire('disconnect'));
    expect(screen.getByText(/Fenêtre IB Gateway fermée.*Nouvel essai dans 3 s\./)).toBeTruthy();
    // No form to type a login in while nothing would receive it.
    expect(screen.queryByRole('button', { name: 'Se connecter' })).toBeNull();
    await settle(3000);
    expect(vnc.windows).toHaveLength(2);
    act(() => vnc.windows[1]!.fire('connect'));
    expect(screen.getByRole('button', { name: 'Se connecter' })).toBeTruthy();
  });

  it('says why the engine opens no window', async () => {
    engine(() => json({ error: 'Pose d’abord le mot de passe du poste.' }, 403));
    render(<GatewayScreen />);
    await vi.waitFor(() => expect(screen.getByText('Pose d’abord le mot de passe du poste.')).toBeTruthy());
    expect(vnc.windows).toEqual([]);
  });
});
