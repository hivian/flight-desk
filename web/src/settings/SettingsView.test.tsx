// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
let webhookRefusal: string | null;
let mail: unknown;
let webhook: { configured: boolean; host: string | null };
let installed: boolean;
beforeEach(() => {
  saved = { hermes: HERMES, notifications: NOTIFICATIONS, mantra: '' };
  sessionRefusal = null;
  webhookRefusal = null;
  mail = null;
  installed = true;
  webhook = { configured: false, host: null };
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const key = url.startsWith(`${API.prefs}/`) ? url.slice(API.prefs.length + 1) : null;
      if (key !== null && init?.method === 'PUT') saved[key] = JSON.parse(init.body as string);
      if (key !== null) return Promise.resolve(key in saved ? json(saved[key]) : json({}, 404));
      if (url === API.session && init?.method === 'DELETE') return Promise.resolve(sessionRefusal ? json({ error: sessionRefusal }, 503) : new Response(null, { status: 204 }));
      if (url === API.session) return Promise.resolve(json({ required: true, open: true }));
      if (url === API.voice) return Promise.resolve(json({ installed }));
      if (url === API.mailSettings && mail) return Promise.resolve(json(mail));
      if (url === API.webhookSettings) {
        if (init?.method === 'PUT') {
          saved.webhook = JSON.parse(init.body as string);
          if (webhookRefusal) return Promise.resolve(json({ error: webhookRefusal }, 422));
          webhook = { configured: true, host: 'discord.com' };
        }
        if (init?.method === 'DELETE') webhook = { configured: false, host: null };
        return Promise.resolve(json(webhook));
      }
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
    await screen.findByRole('checkbox', { name: /Talk to Hermes with .*/ });
    flip(/Talk to Hermes with .*/);
    flip(/Hermes draws on the chart without asking/);
    fireEvent.click(screen.getByRole('radio', { name: 'After a pause' }));
    expect(screen.getByText('A one-second pause sends what you said. Speaking interrupts Hermes.')).toBeTruthy();
    flip(/^Play a sound for each alert/);
    await waitFor(() => {
      expect(saved.hermes).toEqual({ ...HERMES, discreet: !HERMES.discreet, voice: !HERMES.voice, voiceEnd: 'silence', draws: false });
      expect(saved.notifications).toEqual({ ...NOTIFICATIONS, alertSound: !NOTIFICATIONS.alertSound });
    });
  });

  it('says how to add the voice where it is not installed, his drawings still the trader’s to choose', async () => {
    installed = false;
    render(<SettingsView />);
    expect((await screen.findByRole('link', { name: 'How to add it' })).getAttribute('href')).toContain('HERMES.md#voice-at-the-desk');
    expect(screen.queryByRole('checkbox', { name: /Talk to Hermes with/ })).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Hermes draws on the chart/ }).checked).toBe(true);
  });

  it('chooses what the phone gets, kind by kind, and offers mail once it has an account', async () => {
    const { unmount } = render(<SettingsView />);
    await screen.findByRole('button', { name: 'Log out' });
    const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
    // As before the choice existed: all on the phone.
    expect(box('Conversation notes, Phone').checked).toBe(true);
    for (const name of ['Email', 'Webhook']) expect(screen.queryByRole('columnheader', { name })).toBeNull();
    fireEvent.click(box('Daily signal, Phone'));
    await waitFor(() => expect(saved.notifications).toEqual({ ...NOTIFICATIONS, phone: NOTIFICATIONS.phone.filter((kind) => kind !== 'signal') }));
    unmount();
    mail = { configured: true, host: 'smtp.example.org', port: 587, user: 'u', from: 'a@example.org', to: 'a@example.org' };
    render(<SettingsView />);
    expect(await screen.findByRole('columnheader', { name: 'Email' })).toBeTruthy();
    fireEvent.click(box('Price alerts, Email'));
    await waitFor(() => expect(saved.notifications).toMatchObject({ mail: ['account', 'events'] }));
  });

  it('ticks the margin cushion and the day loss apart, from what their one line had, and keeps them so', async () => {
    mail = { configured: true, host: 'smtp.example.org', port: 587, user: 'u', from: 'a@example.org', to: 'a@example.org' };
    webhook = { configured: true, host: 'discord.com' };
    // Kept before the update: ticked on the phone, not on the webhook nor by mail, other lines unticked too.
    saved.notifications = { alertSound: false, phone: ['account', 'fill'], webhook: ['signal'], mail: ['events'] };
    const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
    const ticked = () => screen.getAllByRole<HTMLInputElement>('checkbox', { name: /, (Phone|Webhook|Email)$/ }).filter((each) => each.checked).map((each) => each.getAttribute('aria-label'));
    const opened = async () => {
      const view = render(<SettingsView />);
      await screen.findByRole('columnheader', { name: 'Email' });
      await screen.findByRole('columnheader', { name: 'Webhook' });
      return view;
    };
    const { unmount } = await opened();
    expect(screen.getAllByRole('rowheader').slice(0, 4).map((each) => each.textContent)).toEqual(['Orders filled', 'Margin cushion', 'Day loss', 'Earnings and dividends']);
    await waitFor(() => expect(ticked()).toEqual(['Orders filled, Phone', 'Margin cushion, Phone', 'Day loss, Phone', 'Earnings and dividends, Email', 'Daily signal, Webhook']));
    fireEvent.click(box('Day loss, Phone'));
    fireEvent.click(box('Margin cushion, Email'));
    fireEvent.click(box('Day loss, Webhook'));
    const chosen = ['Orders filled, Phone', 'Margin cushion, Phone', 'Margin cushion, Email', 'Day loss, Webhook', 'Earnings and dividends, Email', 'Daily signal, Webhook'];
    expect(ticked()).toEqual(chosen);
    await waitFor(() => expect(saved.notifications).toMatchObject({ alertSound: false, phone: ['account', 'fill'], dayLoss: ['webhook'] }));
    // Opened again, on another browser: the engine's copy alone.
    unmount();
    localStorage.clear();
    await opened();
    await waitFor(() => expect(ticked()).toEqual(chosen));
  });

  it('takes the trader’s webhook once a message has reached it, then what goes there', async () => {
    render(<SettingsView />);
    const card = await screen.findByRole('form', { name: 'Webhook' });
    const field = within(card).getByLabelText<HTMLInputElement>('Webhook URL');
    const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
    webhookRefusal = 'The webhook answered 404: check its address.';
    fireEvent.change(field, { target: { value: ' https://discord.com/api/webhooks/1/x ' } });
    fireEvent.submit(card);
    expect(await within(card).findByText(webhookRefusal)).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Webhook' })).toBeNull();
    webhookRefusal = null;
    fireEvent.submit(card);
    expect(await screen.findByRole('columnheader', { name: 'Webhook' })).toBeTruthy();
    expect(saved.webhook).toEqual({ url: 'https://discord.com/api/webhooks/1/x' });
    expect(card.textContent).toContain('The desk posts to your channel on discord.com.');
    // All it can take but the analyses; a fill never goes there.
    expect([box('Daily signal, Webhook').checked, box('Hermes’ analyses, Webhook').checked]).toEqual([true, false]);
    expect(screen.queryByRole('checkbox', { name: 'Orders filled, Webhook' })).toBeNull();
    fireEvent.click(box('Hermes’ analyses, Webhook'));
    await waitFor(() => expect(saved.notifications).toMatchObject({ webhook: [...NOTIFICATIONS.webhook, 'analysis'] }));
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
