import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { HermesPrefs, type VoiceStatus } from '../../../shared/schemas.ts';
import { getJson } from '../api.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// What Hermes may read of the account, kept by the engine with the other preferences (its MCP tools read it at each
// call), a copy in this browser.
const HERMES_STORAGE_KEY = 'flight-desk:hermes';
const parse = (stored: unknown): HermesPrefs => HermesPrefs.safeParse(stored ?? {}).data ?? HermesPrefs.parse({});
function load(): HermesPrefs {
  try {
    return parse(JSON.parse(localStorage.getItem(HERMES_STORAGE_KEY) ?? '{}'));
  } catch {
    return parse({});
  }
}
export const useHermesPrefs = () => useRemotePrefs<HermesPrefs>('hermes', HERMES_STORAGE_KEY, load, parse);

// Whether the desk has its voice (its speech servers are optional), asked again when the page comes back to the front:
// just installed, they take minutes to start. Null until known.
export function useVoiceInstalled(): boolean | null {
  const [installed, setInstalled] = useState<boolean | null>(null);
  useEffect(() => {
    const ask = () => void getJson<VoiceStatus>(API.voice).then((status) => setInstalled(status.installed), () => undefined);
    ask();
    window.addEventListener('focus', ask);
    return () => window.removeEventListener('focus', ask);
  }, []);
  return installed;
}
