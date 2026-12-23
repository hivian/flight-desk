// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DevicesStatus } from '../../../shared/schemas.ts';
import { DeviceForm } from './DeviceForm.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const PHONE = { id: 'p1', label: 'iPhone', addedAt: 1_700_000_000_000 };
const NAME = 'Recevoir les notifications sur cet appareil';

// A browser that can take notifications, its permission as the trader answers it, and the engine it signs up with.
function setUp({ permission = 'granted', refused = null as string | null, devices = [] as DevicesStatus['devices'] } = {}) {
  const engine = { devices };
  const subscription = { unsubscribe: vi.fn(async () => true), toJSON: () => ({ endpoint: 'https://web.push.apple.com/p1' }) };
  const pushManager = { getSubscription: vi.fn(async () => subscription), subscribe: vi.fn(async () => subscription) };
  const registration = { pushManager, unregister: vi.fn(async () => true) };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', vi.fn());
  vi.stubGlobal('Notification', { requestPermission: vi.fn(async () => permission) });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: vi.fn(async () => registration), ready: Promise.resolve(registration), getRegistration: async () => registration } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (refused) return json({ error: refused }, 502);
        engine.devices = [PHONE];
        return json({ id: PHONE.id });
      }
      if (init?.method === 'DELETE') engine.devices = engine.devices.filter(({ id }) => !url.endsWith(id));
      return json({ publicKey: 'KEY', devices: engine.devices });
    }),
  );
  return { pushManager, registration };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('the notifications on this device', () => {
  it('signs this browser up with the desk’s key, says which device it is, and signs it off', async () => {
    const { pushManager, registration } = setUp();
    render(<DeviceForm />);
    const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: NAME });
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await screen.findByText('iPhone');
    expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: 'KEY' });
    expect(box.checked).toBe(true);
    expect(screen.getByRole('listitem').textContent).toContain('(celui-ci)');
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);
    await vi.waitFor(() => expect(screen.queryByText('iPhone')).toBeNull());
    expect(registration.unregister).toHaveBeenCalledOnce();
    expect(box.checked).toBe(false);
  });

  it('says why nothing comes: refused by the trader, or by the service', async () => {
    setUp({ permission: 'denied' });
    render(<DeviceForm />);
    const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: NAME });
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Notifications refusées/);
    expect(box.checked).toBe(false);
    cleanup();
    setUp({ refused: 'Notification non envoyée : le service de notifications a répondu 403' });
    render(<DeviceForm />);
    const again = await screen.findByRole<HTMLInputElement>('checkbox', { name: NAME });
    await vi.waitFor(() => expect(again.disabled).toBe(false));
    fireEvent.click(again);
    expect((await screen.findByRole('alert')).textContent).toContain('403');
    expect(localStorage.getItem('flight-desk:device')).toBeNull();
  });

  it('names the setting to turn on when Brave keeps its notification service off', async () => {
    const { pushManager } = setUp();
    pushManager.subscribe.mockRejectedValue(new DOMException('Registration failed - push service error'));
    vi.stubGlobal('navigator', Object.create(navigator, { brave: { value: {} } }));
    render(<DeviceForm />);
    const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: NAME });
    await vi.waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);
    expect((await screen.findByRole('alert')).textContent).toContain('« Utiliser les services de Google de messagerie push »');
  });

  it('takes a lost phone off from another device, and tells an iPhone to install the desk first', async () => {
    setUp({ devices: [PHONE] });
    render(<DeviceForm />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retirer iPhone' }));
    await vi.waitFor(() => expect(screen.queryByText('iPhone')).toBeNull());
    cleanup();
    vi.stubGlobal('isSecureContext', false);
    render(<DeviceForm />);
    await screen.findByText('Ouvre le poste par une adresse en HTTPS pour recevoir des notifications.');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
