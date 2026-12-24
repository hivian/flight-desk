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
    await screen.findByRole('button', { name: 'Se déconnecter' });
    const flip = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }));
    flip(/jamais de montants/);
    flip(/^Parler à Hermes avec/);
    fireEvent.click(screen.getByRole('radio', { name: 'Après un silence' }));
    expect(screen.getByText('Une seconde de silence envoie ta phrase. Parler coupe Hermes.')).toBeTruthy();
    flip(/^Sonner à chaque alerte/);
    await waitFor(() => {
      expect(saved.hermes).toEqual({ ...HERMES, discreet: !HERMES.discreet, voice: !HERMES.voice, voiceEnd: 'silence' });
      expect(saved.notifications).toEqual({ ...NOTIFICATIONS, alertSound: !NOTIFICATIONS.alertSound });
    });
  });

  it('chooses what the phone and Discord get, kind by kind, and offers mail once it has an account', async () => {
    const { unmount } = render(<SettingsView />);
    await screen.findByRole('button', { name: 'Se déconnecter' });
    const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
    // As before the choice existed: all on the phone, all Discord can take but the analyses.
    expect(box('Notes de conversation, Téléphone').checked).toBe(true);
    expect([box('Signal du jour, Discord').checked, box('Analyses de Hermes, Discord').checked]).toEqual([true, false]);
    // A fill never went to Discord.
    expect(screen.queryByRole('checkbox', { name: 'Ordres exécutés, Discord' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Mail' })).toBeNull();
    fireEvent.click(box('Signal du jour, Téléphone'));
    fireEvent.click(box('Signal du jour, Discord'));
    fireEvent.click(box('Analyses de Hermes, Discord'));
    await waitFor(() => expect(saved.notifications).toEqual({ ...NOTIFICATIONS, phone: NOTIFICATIONS.phone.filter((kind) => kind !== 'signal'), discord: [...NOTIFICATIONS.discord.filter((kind) => kind !== 'signal'), 'analysis'] }));
    unmount();
    mail = { configured: true, host: 'smtp.example.org', port: 587, user: 'u', from: 'a@example.org', to: 'a@example.org' };
    render(<SettingsView />);
    expect(await screen.findByRole('columnheader', { name: 'Mail' })).toBeTruthy();
    fireEvent.click(box('Alertes de prix, Mail'));
    await waitFor(() => expect(saved.notifications).toMatchObject({ mail: ['account', 'events'] }));
  });

  it('starts the mantra from the example, keeps the trader’s own words, and reads it again on demand', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { href: window.location.href, reload });
    localStorage.setItem(MANTRA_READ_KEY, '2026-12-23');
    render(<SettingsView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Partir de l’exemple' }));
    const words = screen.getByLabelText<HTMLTextAreaElement>('Mantra du matin');
    expect(words.value).toMatch(/Warren Buffett/);
    expect(screen.queryByRole('button', { name: 'Partir de l’exemple' })).toBeNull();
    fireEvent.change(words, { target: { value: 'Je suis mon plan.' } });
    await waitFor(() => expect(saved.mantra).toBe('Je suis mon plan.'));
    fireEvent.click(screen.getByRole('button', { name: 'Relire maintenant' }));
    expect([localStorage.getItem(MANTRA_READ_KEY), reload.mock.calls.length]).toEqual([null, 1]);
  });

  it('closes this browser’s session, and says so when the engine could not', async () => {
    const closed = vi.fn();
    window.addEventListener(SESSION_CLOSED, closed);
    render(<SettingsView />);
    sessionRefusal = 'Le moteur redémarre.';
    const leave = await screen.findByRole('button', { name: 'Se déconnecter' });
    await act(async () => void fireEvent.click(leave));
    expect((await screen.findByText('Le moteur redémarre.')).getAttribute('role')).toBe('alert');
    expect(closed).not.toHaveBeenCalled();
    sessionRefusal = null;
    await act(async () => void fireEvent.click(leave));
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    window.removeEventListener(SESSION_CLOSED, closed);
  });
});
