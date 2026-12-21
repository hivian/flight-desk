import { useSyncExternalStore } from 'react';

// The stylesheet's own limit (--breakpoint-desk): under it, one thing at a time on screen.
const desk = () => window.matchMedia('(min-width: 1100px)');
const follow = (changed: () => void) => {
  const media = desk();
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};
export const usePhone = () => useSyncExternalStore(follow, () => !desk().matches);
