import { useRemotePrefs } from '../use-remote-prefs.ts';

// The words read before the desk, once a day (MantraGate): the trader's own, written in Settings and kept by the engine
// like the other preferences, the same from every browser. Off until written: empty, nothing is read. The example below is offered in Settings to start from.
const EXAMPLE_LINES = [
  '“Rule No. 1: never lose money. Rule No. 2: never forget rule No. 1.” Warren Buffett',
  '“Risk comes from not knowing what you’re doing.” Warren Buffett',
  'Do I have a plan for each open position?',
];
export const exampleMantra = () => EXAMPLE_LINES.map((line) => line).join('\n');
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
