import { useSyncExternalStore } from 'react';

// The amounts hidden, for a screen shown or shared: every money figure of the page reads as the mask, the percentages,
// prices and quantities stay. Per viewer, kept in this browser like the theme.
const INCOGNITO_STORAGE_KEY = 'flight-desk:incognito';
export const MONEY_MASK = '••••';
const listeners = new Set<() => void>();
let hidden = false;

export const isIncognito = () => hidden;

export function setIncognito(next: boolean) {
  hidden = next;
  try {
    localStorage.setItem(INCOGNITO_STORAGE_KEY, next ? '1' : '0');
  } catch {
    // Not stored: the choice holds until the page reloads.
  }
  for (const listener of listeners) listener();
}

// The stored choice, before the first render.
export function initIncognito() {
  try {
    hidden = localStorage.getItem(INCOGNITO_STORAGE_KEY) === '1';
  } catch {
    hidden = false;
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useIncognito = () => useSyncExternalStore(subscribe, isIncognito);
