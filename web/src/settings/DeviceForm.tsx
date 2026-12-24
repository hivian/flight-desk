import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { DevicesStatus } from '../../../shared/schemas.ts';
import { deleteJson, errorText, getJson, postJson } from '../api.ts';
import { dateFormat } from '../format.ts';
import { useEngineData } from '../use-engine.ts';

// Which of the engine's devices this browser is.
const DEVICE_STORAGE_KEY = 'flight-desk:device';
const ADDED = dateFormat({ day: 'numeric', month: 'short', year: 'numeric' });

// Why this browser cannot take the notifications, null when it can.
function obstacle(): string | null {
  if (!window.isSecureContext) return 'Open the desk at an HTTPS address to get notifications.';
  if ('PushManager' in window && 'serviceWorker' in navigator && 'Notification' in window) return null;
  return /iPhone|iPad/.test(navigator.userAgent)
    ? 'On an iPhone, first open the desk in Safari, add it to the home screen (Share button, then “Add to Home Screen”), and open it from its icon.'
    : 'This browser does not support notifications.';
}

// Why it was not signed up, when the trader or the browser said no.
async function signUp(publicKey: string): Promise<string | undefined> {
  // Asked first: Safari only lets the page ask in answer to the trader's touch.
  if ((await Notification.requestPermission()) !== 'granted') return 'Notifications refused: allow them for the desk in the device’s settings, then try again.';
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  // One left by an earlier sign-up may hold another key of the engine.
  await (await pushManager.getSubscription())?.unsubscribe();
  const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }).catch(() => null);
  if (!subscription) return 'brave' in navigator ? 'Brave turns this service off by default: enable “Use Google services for push messaging” (Settings › Privacy and security), restart Brave, then try again.' : 'This browser could not reach its notification service.';
  const { id } = await postJson<{ id: string }>(API.devices, subscription.toJSON());
  localStorage.setItem(DEVICE_STORAGE_KEY, id);
}
// This browser taken off, at the engine and here; nothing to do when it never signed up. Also as the trader logs out.
export async function signOff(): Promise<void> {
  const own = localStorage.getItem(DEVICE_STORAGE_KEY);
  if (own === null) return;
  await deleteJson(`${API.devices}/${own}`);
  localStorage.removeItem(DEVICE_STORAGE_KEY);
  const registration = await navigator.serviceWorker?.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
  await registration?.unregister();
}

// The desk's notifications on this very device, page closed included, and the devices that take them.
export function DeviceForm() {
  const { data: status, error, set } = useEngineData<DevicesStatus>(API.devices);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const own = localStorage.getItem(DEVICE_STORAGE_KEY);
  const on = status?.devices.some(({ id }) => id === own) ?? false;
  const why = obstacle();
  const run = (work: () => Promise<string | void>) => {
    setBusy(true);
    setFailed(null);
    work()
      .then((refusal) => setFailed(refusal ?? null))
      .then(() => getJson<DevicesStatus>(API.devices))
      .then(set)
      .catch((failure: unknown) => setFailed(errorText(failure)))
      .finally(() => setBusy(false));
  };
  const drop = (id: string) => run(() => (id === own ? signOff() : deleteJson(`${API.devices}/${id}`).then(() => undefined)));
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">On this device</h3>
        <p className="mt-1 text-2xs text-muted">
          They arrive even with the desk closed. Their content is encrypted all the way to the device, but may show on its lock screen, depending on your settings.
        </p>
      </div>
      {why ? (
        <p className="text-2xs text-ink-2">{why}</p>
      ) : (
        <label className="touch flex items-center gap-2">
          <input type="checkbox" checked={on} disabled={busy || !status} onChange={() => (on ? drop(own!) : run(() => signUp(status!.publicKey)))} />
          Get notifications on this device
        </label>
      )}
      {(failed ?? error) && (
        <p role="alert" className="text-2xs text-critical-ink">
          {failed ?? error}
        </p>
      )}
      {status && status.devices.length > 0 && (
        <ul aria-label="Registered devices" className="grid divide-y divide-rule border-t border-rule">
          {status.devices.map(({ id, label, addedAt }) => (
            <li key={id} className="flex items-center justify-between gap-3 py-1 text-2xs">
              <span className="text-ink-2">
                <b className="text-ink">{label}</b> {id === own ? '(this one)' : ''} {t('since {date}', { date: ADDED.format(addedAt) })}
              </span>
              <button type="button" disabled={busy} onClick={() => drop(id)} aria-label={t('Remove {name}', { name: label })} className="touch rounded-control px-2 text-ink-2 hover:bg-raised hover:text-ink">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
