import { msg, t } from '../../../shared/i18n.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// The words read before the desk, once a day (MantraGate): the trader's own, written in Settings and kept by the engine
// like the other preferences, the same from every browser. A line ending in a question mark is answered by yes or no.
// Off until written: empty, nothing is read. The example below is offered in Settings to start from.
const EXAMPLE_LINES = [
  msg('« Règle n° 1 : ne jamais perdre d’argent. Règle n° 2 : ne jamais oublier la règle n° 1. » Warren Buffett'),
  msg('« Le risque vient de ne pas savoir ce que l’on fait. » Warren Buffett'),
  msg('Ai-je un plan pour chaque position ouverte ?'),
];
export const exampleMantra = () => EXAMPLE_LINES.map((line) => t(line)).join('\n');
const PREF_KEY = 'mantra';
export const MANTRA_STORAGE_KEY = 'desk-mantra';
// The desk's day the mantra was last read in this browser.
export const MANTRA_READ_KEY = 'desk-mantra-read';

const parse = (stored: unknown): string => (typeof stored === 'string' ? stored : '');
const local = (): string => {
  try {
    return parse(JSON.parse(localStorage.getItem(MANTRA_STORAGE_KEY) ?? 'null'));
  } catch {
    return '';
  }
};

export const useMantra = () => useRemotePrefs<string>(PREF_KEY, MANTRA_STORAGE_KEY, local, parse);
