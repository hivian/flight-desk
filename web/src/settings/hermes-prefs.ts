import { HermesPrefs } from '../../../shared/schemas.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// What Hermes may read of the account, kept by the engine with the other preferences (its MCP tools read it at each
// call), a copy in this browser.
const HERMES_STORAGE_KEY = 'flight-desk:hermes';
const parse = (stored: unknown): HermesPrefs => HermesPrefs.safeParse(stored ?? {}).data ?? { discreet: false, voice: true };
function load(): HermesPrefs {
  try {
    return parse(JSON.parse(localStorage.getItem(HERMES_STORAGE_KEY) ?? '{}'));
  } catch {
    return parse({});
  }
}
export const useHermesPrefs = () => useRemotePrefs<HermesPrefs>('hermes', HERMES_STORAGE_KEY, load, parse);
