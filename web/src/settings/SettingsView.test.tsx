// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { HermesPrefs, NotificationPrefs } from '../../../shared/schemas.ts';
import { SESSION_CLOSED } from '../api.ts';
import { MANTRA_READ_KEY } from '../shell/mantra.ts';
import { SettingsView } from './SettingsView.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', etag: '"1"' } });
const HERMES = HermesPrefs.parse({});
const NOTIFICATIONS = NotificationPrefs.parse({});

let saved: Record<string, unknown>;
let sessionRefusal: string | null;
let mail: unknown;
beforeEach(() => {
  saved = { hermes: HERMES, notifications: NOTIFICATIONS, mantra: '' };
  sessionRefusal = null;
  mail = null;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const key = url.startsWith(`${API.prefs}/`) ? url.slice(API.prefs.length + 1) : null;
      if (key !== null && init?.method === 'PUT') saved[key] = JSON.parse(init.body as string);
      if (key !== null) return Promise.resolve(key in saved ? json(saved[key]) : json({}, 404));
      if (url === API.session && init?.method === 'DELETE') return Promise.resolve(sessionRefusal ? json({ error: sessionRefusal }, 503) : new Response(null, { status: 204 }));
      if (url === API.session) return Promise.resolve(json({ required: true, open: true }));
      if (url === API.mailSettings && mail) return Promise.resolve(json(mail));
      // The other cards (the broker's login, the keys, the devices) have their own tests: theirs never answer here.
      return new Promise<Response>(() => undefined);
    }),
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the settings', () => {
  it('keeps at the engine what Hermes may read, how he is spoken to, and what rings', async () => {
    render(<SettingsView />);
    await screen.findByRole('button', { name: 'Log out' });
    const flip = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }));
    flip(/Give Hermes percentages only, never amounts/);
    flip(/Talk to Hermes with .*/);
    fireEvent.click(screen.getByRole('radio', { name: 'After a pause' }));
    expect(screen.getByText('A one-second pause sends what you said. Speaking interrupts Hermes.')).toBeTruthy();
    flip(/^Play a sound for each alert/);
    await waitFor(() => {
      expect(saved.hermes).toEqual({ ...HERMES, discreet: !HERMES.discreet, voice: !HERMES.voice, voiceEnd: 'silence' });
      expect(saved.notifications).toEqual({ ...NOTIFICATIONS, alertSound: !NOTIFICATIONS.alertSound });
    });
  });

  it('chooses what the phone and Discord get, kind by kind, and offers mail once it has an account', async () => {
    const { unmount } = render(<SettingsView />);
    await screen.findByRole('button', { name: 'Log out' });
    const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
    // As before the choice existed: all on the phone, all Discord can take but the analyses.
    expect(box('Conversation notes, Phone').checked).toBe(true);
    expect([box('Daily signal, Discord').checked, box('Hermes’ analyses, Discord').checked]).toEqual([true, false]);
    // A fill never went to Discord.
    expect(screen.queryByRole('checkbox', { name: 'Orders filled, Discord' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Email' })).toBeNull();
    fireEvent.click(box('Daily signal, Phone'));
    fireEvent.click(box('Daily signal, Discord'));
    fireEvent.click(box('Hermes’ analyses, Discord'));
    await waitFor(() => expect(saved.notifications).toEqual({ ...NOTIFICATIONS, phone: NOTIFICATIONS.phone.filter((kind) => kind !== 'signal'), discord: [...NOTIFICATIONS.discord.filter((kind) => kind !== 'signal'), 'analysis'] }));
    unmount();
    mail = { configured: true, host: 'smtp.example.org', port: 587, user: 'u', from: 'a@example.org', to: 'a@example.org' };
    render(<SettingsView />);
    expect(await screen.findByRole('columnheader', { name: 'Email' })).toBeTruthy();
    fireEvent.click(box('Price alerts, Email'));
    await waitFor(() => expect(saved.notifications).toMatchObject({ mail: ['account', 'events'] }));
  });

  it('starts the mantra from the example, keeps the trader’s own words, and reads it again on demand', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { href: window.location.href, reload });
    localStorage.setItem(MANTRA_READ_KEY, '2026-12-23');
    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start from the example' }));
    const words = screen.getByLabelText<HTMLTextAreaElement>('Morning mantra');
    expect(words.value).toMatch(/Warren Buffett/);
    expect(screen.queryByRole('button', { name: 'Start from the example' })).toBeNull();
    fireEvent.change(words, { target: { value: 'I follow my plan.' } });
    await waitFor(() => expect(saved.mantra).toBe('I follow my plan.'));
    fireEvent.click(screen.getByRole('button', { name: 'Read again now' }));
    expect([localStorage.getItem(MANTRA_READ_KEY), reload.mock.calls.length]).toEqual([null, 1]);
  });

  it('closes this browser’s session, and says so when the engine could not', async () => {
    const closed = vi.fn();
    window.addEventListener(SESSION_CLOSED, closed);
    render(<SettingsView />);
    sessionRefusal = 'The engine is restarting.';
    const leave = await screen.findByRole('button', { name: 'Log out' });
    await act(async () => void fireEvent.click(leave));
    expect((await screen.findByText('The engine is restarting.')).getAttribute('role')).toBe('alert');
    expect(closed).not.toHaveBeenCalled();
    sessionRefusal = null;
    await act(async () => void fireEvent.click(leave));
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    window.removeEventListener(SESSION_CLOSED, closed);
  });
});
