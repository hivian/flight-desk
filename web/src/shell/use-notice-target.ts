import { useEffect, useRef } from 'react';
import { NoticeTarget } from '../../../shared/schemas.ts';

// What a touched notification asks the page to show (web/public/sw.js): in the address when it opened the desk, told by
// the service worker when the desk was open. `ready`: the page can show it, its stocks loaded.
export function useNoticeTarget(open: (target: NoticeTarget) => void, ready: boolean) {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!ready) return;
    const go = (value: unknown) => {
      const target = NoticeTarget.safeParse(value);
      if (target.success) latest.current(target.data);
    };
    const asked = new URLSearchParams(location.search).get('open');
    if (asked !== null) {
      history.replaceState(null, '', location.pathname);
      try {
        go(JSON.parse(asked));
      } catch {
        // Not a notification's address: the desk opens as usual.
      }
    }
    const heard = (event: MessageEvent<{ open?: unknown }>) => go(event.data.open);
    navigator.serviceWorker?.addEventListener('message', heard);
    return () => navigator.serviceWorker?.removeEventListener('message', heard);
  }, [ready]);
}
