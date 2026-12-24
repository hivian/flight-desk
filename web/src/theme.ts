import { useSyncExternalStore } from 'react';

export const THEME_CHOICES = { dark: 'Dark', light: 'Light', system: 'System' } as const;
export type ThemeChoice = keyof typeof THEME_CHOICES;
type Theme = Exclude<ThemeChoice, 'system'>;

// Per viewer, kept in this browser like the chart settings. Under a new name since 24 Dec. 2026: the setup asked for a
// theme until then, and what it kept is no choice made in the settings.
export const THEME_STORAGE_KEY = 'flight-desk:look';
const listeners = new Set<() => void>();
const systemLight = () => window.matchMedia('(prefers-color-scheme: light)');

function stored(): ThemeChoice {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value !== null && value in THEME_CHOICES ? (value as ThemeChoice) : 'dark';
  } catch {
    return 'dark';
  }
}

let choice: ThemeChoice = 'dark';
const resolve = (): Theme => (choice === 'system' ? (systemLight().matches ? 'light' : 'dark') : choice);

function apply() {
  document.documentElement.dataset.theme = resolve();
  // The phone's status bar follows the desk's bar under it.
  const bar = getComputedStyle(document.documentElement).getPropertyValue('--color-panel').trim();
  if (bar) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bar);
  for (const listener of listeners) listener();
}

export function setThemeChoice(next: ThemeChoice) {
  choice = next;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Not stored: the choice holds until the page reloads.
  }
  apply();
}

// The stored choice on <html>, before the first render, and kept on the system's while it is the one followed.
export function initTheme() {
  choice = stored();
  systemLight().addEventListener('change', () => choice === 'system' && apply());
  apply();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useThemeChoice = () => useSyncExternalStore(subscribe, () => choice);
export const useTheme = () => useSyncExternalStore(subscribe, resolve);
