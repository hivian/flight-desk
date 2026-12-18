import { NotificationPrefs } from '../../../shared/schemas.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// What the desk sends to Discord and to the phone besides the screen, kept by the engine with the other preferences (the engine reads
// it when an analysis is recorded), a copy in this browser.
const NOTIFICATIONS_STORAGE_KEY = 'flight-desk:notifications';
const parse = (stored: unknown): NotificationPrefs => NotificationPrefs.safeParse(stored ?? {}).data ?? { analysisDiscord: false, analysisPhone: true };
function load(): NotificationPrefs {
  try {
    return parse(JSON.parse(localStorage.getItem(NOTIFICATIONS_STORAGE_KEY) ?? '{}'));
  } catch {
    return parse({});
  }
}
export const useNotificationPrefs = () => useRemotePrefs<NotificationPrefs>('notifications', NOTIFICATIONS_STORAGE_KEY, load, parse);
