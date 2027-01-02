import { ACCOUNT_HEADER, API, BEAT_MS, STREAM_EVENT } from '../../shared/api.ts';
import type { AccountChoice, ApiErrorBody } from '../../shared/schemas.ts';
import { t } from '../../shared/text.ts';

export class ApiError extends Error {
  status: number;
  body: ApiErrorBody;

  constructor(status: number, body: ApiErrorBody) {
    super(body.error);
    this.status = status;
    this.body = body;
  }
}

// Fired when the engine answers that the session is gone: the login screen comes back and says why.
export const SESSION_LOST = 'desk:session-lost';
// Fired once the trader closed the session: the login screen comes back, nothing to say.
export const SESSION_CLOSED = 'desk:session-closed';
// Fired when the engine refuses a gesture of a page that shows an account it is no longer on, its words with it: the page
// loads again (useAccount).
export const ACCOUNT_MOVED = 'desk:account-moved';
export const ENGINE_DOWN = 'The engine is not answering.';

// What to tell the trader of a failed call: the engine's own words, or that it is out of reach (the browser's are in
// English and say nothing of the desk).
export const errorText = (failure: unknown) => (failure instanceof ApiError ? failure.message : ENGINE_DOWN);

export async function parse<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  if (response.ok) return (await response.json()) as T;
  if (response.status === 401 && !response.url.endsWith(API.session)) window.dispatchEvent(new Event(SESSION_LOST));
  const body: ApiErrorBody = await response.json().catch(() => ({ error: t('The engine answered {status}.', { status: response.status }) }));
  if (body.accountMoved) window.dispatchEvent(new CustomEvent(ACCOUNT_MOVED, { detail: body.error }));
  throw new ApiError(response.status, body);
}

export const getJson = <T>(url: string, signal?: AbortSignal) => fetch(url, signal && { signal }).then((r) => parse<T>(r));
// A preference with the engine's tag of the copy; written back over that copy alone, `if-match`, for a 409 when another
// page wrote since. The write's answer carries the new tag.
export const getTagged = <T>(url: string) => fetch(url).then(async (r) => ({ body: await parse<T>(r), etag: r.headers.get('etag') }));
export const putTagged = (url: string, payload: unknown, etag: string | null) =>
  fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json', ...(etag ? { 'if-match': etag } : {}) }, body: JSON.stringify(payload) }).then(async (r) => {
    await parse<undefined>(r);
    return r.headers.get('etag');
  });

// The account on screen, told with each write.
let shown: AccountChoice | null = null;
export const showAccount = (account: AccountChoice) => {
  shown = account;
};

const withBody = <T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, signal?: AbortSignal) =>
  fetch(url, {
    method,
    headers: { ...(payload !== undefined && { 'content-type': 'application/json' }), ...(shown && { [ACCOUNT_HEADER]: shown }) },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
    signal,
  }).then((r) => parse<T>(r));

export const postJson = <T>(url: string, payload: unknown, signal?: AbortSignal) => withBody<T>('POST', url, payload, signal);
export const putJson = <T>(url: string, payload: unknown) => withBody<T>('PUT', url, payload);
export const patchJson = <T>(url: string, payload: unknown) => withBody<T>('PATCH', url, payload);
export const deleteJson = <T>(url: string) => withBody<T>('DELETE', url);

// The session closed at the engine, then on the page.
export const closeSession = () => deleteJson(API.session).then(() => window.dispatchEvent(new Event(SESSION_CLOSED)));

// The page's one live stream (account, quotes, news, and the bars of the chart on screen), opened by its first listener
// and closed with its last: a browser keeps six connections to the desk at most, across its tabs, and a stream holds one
// for as long as it is open. Another chart opens it again, the account, quotes and news sent again with it.
const listeners = new Map<string, Set<(data: unknown) => void>>();
const failures = new Set<() => void>();
let barsAsked: string | null = null;
let listShown: string | null = null;
let source: EventSource | null = null;
// Two beats missed: the engine is gone, whatever the connection says.
const SILENCE_MS = 2.5 * BEAT_MS;
// The browser opens a stream cut short again by itself, never one that was refused (the engine starting, its proxy
// answering for it).
const REOPEN_MS = 3_000;
let reopening: ReturnType<typeof setTimeout> | undefined;
// The events the open stream hands to their listeners.
let attached = new Set<string>();

function attach(event: string) {
  if (!source || attached.has(event)) return;
  attached.add(event);
  source.addEventListener(event, (received: MessageEvent<string>) => {
    const data: unknown = JSON.parse(received.data);
    for (const listener of listeners.get(event) ?? []) listener(data);
  });
}

function lost() {
  for (const failed of failures) failed();
  reopen();
}

function reopen() {
  source?.close();
  clearTimeout(reopening);
  attached = new Set();
  const query = [barsAsked, listShown && new URLSearchParams({ list: listShown }).toString()].filter(Boolean).join('&');
  source = listeners.size > 0 ? new EventSource(query ? `${API.liveStream}?${query}` : API.liveStream) : null;
  if (!source) return;
  for (const event of listeners.keys()) attach(event);
  // Watched from its first beat on: an engine older than the page sends none.
  source.addEventListener(STREAM_EVENT.beat, () => {
    clearTimeout(reopening);
    reopening = setTimeout(lost, SILENCE_MS);
  });
  source.addEventListener('error', () => {
    for (const failed of failures) failed();
    clearTimeout(reopening);
    if (source?.readyState === EventSource.CLOSED) reopening = setTimeout(reopen, REOPEN_MS);
  });
}

export function listen<T>(event: string, onData: (data: T) => void, onError?: () => void): () => void {
  const listener = onData as (data: unknown) => void;
  const set = listeners.get(event) ?? new Set();
  set.add(listener);
  listeners.set(event, set);
  if (onError) failures.add(onError);
  if (source) attach(event);
  else reopen();
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(event);
    if (onError) failures.delete(onError);
    if (listeners.size === 0) reopen();
  };
}

// The list open on the page: the engine keeps its stocks' quotes live for as long as the stream is open.
export function showList(id: string | null) {
  if (id === listShown) return;
  listShown = id;
  if (source) reopen();
}

// The bars of the chart on screen (`query`: its symbol and period), on the live stream.
export function listenBars<T>(query: string, onBar: (bar: T) => void, event: string): () => void {
  barsAsked = query;
  const stop = listen(event, onBar);
  reopen();
  return () => {
    stop();
    if (barsAsked !== query) return;
    barsAsked = null;
    if (source) reopen();
  };
}
