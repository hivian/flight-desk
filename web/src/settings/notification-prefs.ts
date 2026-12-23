import { NotificationPrefs } from '../../../shared/schemas.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// What leaves the desk, kept by the engine with the other preferences (it reads it as each thing leaves), a copy in this
// browser.
const NOTIFICATIONS_STORAGE_KEY = 'flight-desk:notifications';
const parse = (stored: unknown): NotificationPrefs => NotificationPrefs.safeParse(stored ?? {}).data ?? NotificationPrefs.parse({});
function load(): NotificationPrefs {
  try {
    return parse(JSON.parse(localStorage.getItem(NOTIFICATIONS_STORAGE_KEY) ?? '{}'));
  } catch {
    return parse({});
  }
}
export const useNotificationPrefs = () => useRemotePrefs<NotificationPrefs>('notifications', NOTIFICATIONS_STORAGE_KEY, load, parse);
