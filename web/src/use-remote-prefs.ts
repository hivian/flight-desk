import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { API } from '../../shared/api.ts';
import { ApiError, getTagged, putTagged } from './api.ts';

// A preference the engine keeps under its key, the same from every browser and origin the desk is opened from, with
// a copy in this browser's storage for the first paint and for an engine away. The browser's copy seeds the engine the
// first time; from then on the engine's copy wins when the page opens and whenever it comes back to the front, and
// each change goes to it a moment later, over the copy it was read from. When another page wrote meanwhile (the engine
// refuses the stale write), this page reads the engine's copy and plays its own changes again over it, so that neither
// page's change is lost: a unit of time picked here lands on the templates saved there.
const SEND_AFTER_MS = 400;
// Several components hold the same preference on one page (the settings and the chart both read Hermes'): a change made
// in one reaches the others at once, which take it as already sent.
const samePage = new EventTarget();

const played = <T,>(copy: T, changes: readonly SetStateAction<T>[]) => changes.reduce<T>((current, change) => (typeof change === 'function' ? (change as (current: T) => T)(current) : change), copy);

export function useRemotePrefs<T>(key: string, storageKey: string, local: () => T, parse: (stored: unknown) => T): [T, Dispatch<SetStateAction<T>>] {
  const [prefs, setPrefs] = useState(local);
  const latest = useRef(prefs);
  latest.current = prefs;
  const parseRef = useRef(parse);
  parseRef.current = parse;
  // What the engine holds, as JSON, and the tag of that copy: nothing goes back unchanged, nothing before the engine's
  // copy is known (null).
  const held = useRef<string | null>(null);
  const etag = useRef<string | null>(null);
  // Counts the copies taken: a change that played over one gives what this page already shows is still to be sent.
  const [copies, setCopies] = useState(0);
  const take = (next: T) => {
    setPrefs(next);
    setCopies((count) => count + 1);
  };
  // The changes made here since the last write the engine took, as they were asked (a value, or a function of the
  // value before): played again over the engine's copy when a write is refused.
  const pending = useRef<SetStateAction<T>[]>([]);
  // One write at a time: the next waits for the tag the one before brings back.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const url = `${API.prefs}/${key}`;
  const self = useRef({});
  const change: Dispatch<SetStateAction<T>> = (action) => {
    pending.current.push(action);
    setPrefs(action);
  };
  // The engine's copy taken: always at first, the changes made while it was on its way played over it, else only when it
  // differs from what this page holds, and nothing changed here since it was asked for: the send tells what went stale.
  const adopt = (onlyChanged: boolean) => {
    const before = JSON.stringify(latest.current);
    return getTagged<unknown>(url).then(({ body, etag: tag }) => {
      if (onlyChanged && JSON.stringify(latest.current) !== before) return;
      // Known already, from another holder on the page or a first answer (StrictMode asks twice): only its tag is missing.
      if (!onlyChanged && held.current !== null) {
        etag.current ??= tag;
        return;
      }
      const json = JSON.stringify(body);
      const changed = json !== held.current;
      const early = onlyChanged ? [] : pending.current;
      held.current = json;
      etag.current = tag;
      if (changed || !onlyChanged) take(played(parseRef.current(body), early));
    });
  };
  // Written elsewhere since this page read it: the engine's copy taken, this page's changes played over it, and the
  // result sent in its turn.
  const rebase = () =>
    getTagged<unknown>(url).then(({ body, etag: tag }) => {
      held.current = JSON.stringify(body);
      etag.current = tag;
      take(played(parseRef.current(body), pending.current));
    });

  useEffect(() => {
    void adopt(false).catch((failure: unknown) => {
      if (!(failure instanceof ApiError) || failure.status !== 404) return;
      // Nothing kept yet: this browser's copy becomes the engine's.
      held.current = JSON.stringify(latest.current);
      void putTagged(url, latest.current, null).then(
        (tag) => {
          etag.current = tag;
          pending.current = [];
        },
        () => (held.current = ''),
      );
    });
    // Back to the front: another page may have written meanwhile. A change of this page not sent yet is kept; its
    // send tells whether it went stale.
    const onFront = () => {
      if (document.visibilityState !== 'hidden' && held.current === JSON.stringify(latest.current)) void adopt(true).catch(() => undefined);
    };
    const onSibling = (event: Event) => {
      const { from, json } = (event as CustomEvent<{ from: object; json: string }>).detail;
      if (from === self.current) return;
      held.current = json;
      setPrefs(parseRef.current(JSON.parse(json)));
    };
    window.addEventListener('focus', onFront);
    document.addEventListener('visibilitychange', onFront);
    samePage.addEventListener(url, onSibling);
    return () => {
      window.removeEventListener('focus', onFront);
      document.removeEventListener('visibilitychange', onFront);
      samePage.removeEventListener(url, onSibling);
    };
  }, [url]);

  useEffect(() => {
    const json = JSON.stringify(prefs);
    try {
      localStorage.setItem(storageKey, json);
    } catch {
      // Blocked storage: the settings last until the page closes, and the engine has them.
    }
    if (held.current === null) return;
    if (held.current === json) {
      // Nothing to send: once the write on its way is over, nothing to play again either.
      queue.current = queue.current.then(() => {
        if (held.current === JSON.stringify(latest.current)) pending.current = [];
      });
      return;
    }
    samePage.dispatchEvent(new CustomEvent(url, { detail: { from: self.current, json } }));
    const timer = setTimeout(() => {
      held.current = json;
      queue.current = queue.current.then(() => {
        const sent = pending.current.length;
        return putTagged(url, prefs, etag.current).then(
          (tag) => {
            etag.current = tag;
            pending.current.splice(0, sent);
          },
          (failure: unknown) => {
            held.current = '';
            if (failure instanceof ApiError && failure.status === 409) return rebase().catch(() => undefined);
          },
        );
      });
    }, SEND_AFTER_MS);
    return () => clearTimeout(timer);
  }, [prefs, copies, storageKey, url]);

  return [prefs, change];
}
