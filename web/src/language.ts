import { useSyncExternalStore } from 'react';
import { API } from '../../shared/api.ts';
import { isLanguage, setLanguage, type Language } from '../../shared/i18n.ts';
import { ApiError, getJson, putJson } from './api.ts';

// The desk's language: one for the desk, kept by the engine under its preferences as the chart's settings are, with a
// copy in this browser for the first paint. Changed, the whole page is drawn again in it (its root takes the language
// as its key).
export const LANGUAGE_STORAGE_KEY = 'flight-desk:language';
const PREF_URL = `${API.prefs}/language`;
const listeners = new Set<() => void>();

// A newcomer's: the browser's, French for a French browser and English otherwise, until the engine or the settings say.
let choice: Language = navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en';
try {
  const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  if (isLanguage(stored)) choice = stored;
} catch {
  // Blocked storage: the browser's language until the engine says.
}

function apply(next: Language) {
  choice = next;
  setLanguage(next);
  document.documentElement.lang = next;
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
  } catch {
    // The engine keeps it.
  }
  for (const listener of listeners) listener();
}

export function initLanguage() {
  setLanguage(choice);
  document.documentElement.lang = choice;
}

// Picked in the settings: applied at once, and kept by the engine.
export function setLanguageChoice(next: Language) {
  if (next === choice) return;
  apply(next);
  void putJson(PREF_URL, next).catch(() => undefined);
}

// Picked before the desk has its account (the onboarding's first screen): applied and kept in this browser; the
// engine, shut until then, takes it from here once the session opens.
export function previewLanguage(next: Language) {
  if (next !== choice) apply(next);
}

// Once the session is open: the engine's choice wins over this browser's copy; this browser's seeds an engine without one.
export async function syncLanguageWithEngine() {
  try {
    const stored = await getJson<unknown>(PREF_URL);
    if (isLanguage(stored) && stored !== choice) apply(stored);
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 404) await putJson(PREF_URL, choice).catch(() => undefined);
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useLanguage = () => useSyncExternalStore(subscribe, () => choice);
