import { useEffect, useState } from 'react';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import type { JournalRead } from '../../../shared/schemas.ts';
import { getJson, listen, putJson } from '../api.ts';

// How far the journal is read, kept by the engine so the computer and the phone agree: asked at the start, again at each
// note Hermes keeps and when the page comes back on screen (a phone's stream sleeps with it), and told by the engine when
// another page reads it. An answer older than the one held (a slow read crossing a mark) is dropped.
export function useJournalRead() {
  const [read, setRead] = useState<JournalRead | null>(null);
  const take = (next: JournalRead) => setRead((current) => (current && next.seen < current.seen ? current : next));
  useEffect(() => {
    const load = () => void getJson<JournalRead>(API.journalRead).then(take, () => undefined);
    const shown = () => document.visibilityState === 'visible' && load();
    load();
    const stops = [listen<JournalRead>(STREAM_EVENT.journalRead, take), listen(STREAM_EVENT.note, load)];
    document.addEventListener('visibilitychange', shown);
    return () => {
      for (const stop of stops) stop();
      document.removeEventListener('visibilitychange', shown);
    };
  }, []);
  // Read up to the note `seen`.
  const markRead = (seen: number) => void putJson<JournalRead>(API.journalRead, { seen }).then(take, () => undefined);
  return { read, markRead };
}
