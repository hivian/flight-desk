import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { messageOf } from '../../../shared/errors.ts';
import { isRelease } from '../../../shared/news-rules.ts';
import type { NewsCategory, NewsFeedState, NewsItem } from '../../../shared/schemas.ts';
import type { LiveFeed } from '../http.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';

const STREAM_URL = 'wss://stream.data.alpaca.markets/v1beta1/news';
const NEWS_URL = 'https://data.alpaca.markets/v1beta1/news';
const PAGE_SIZE = 50;
// The pages read back as an account opens, newest first, until the tab is full: a strict gate keeps a few headlines
// a page, and some 30 pages cover a busy day.
const REFILL_PAGES = 30;
// The latest headlines read again over REST: what the stream missed while cut, or never sent, as it may stay silent
// while subscribed.
export const POLL_MS = 30_000;
const POLL_TIMEOUT_MS = 10_000;
// The latest headlines kept, on screen and on disk.
const NEWS_KEPT = 50;
const RECONNECT_MS = { min: 1_000, max: 30_000 };
// Headlines arriving together reach the page together: one refresh, one beep.
export const PUSH_DELAY_MS = 2_000;

// Alpaca's free feed carries no priority: Benzinga's section, in the URL, tells the headlines that move markets, the
// whole market's. A single company's (its results, « Why Is IonQ Stock Surging Monday? », an analyst's price target, a
// biotech trial) pass for the trader's own stocks alone.
const KEPT_SECTIONS = [
  '/economics/macro-economic-events/',
  '/markets/macro-economic-events/',
  '/markets/economic-data/',
  '/markets/market-summary/',
  '/crypto/cryptocurrency/',
  '/government/',
];
// Never worth a trade, whatever their section or stocks: Benzinga's automated lists (« 12 Energy Stocks Moving In
// Tuesday's After-Market Session »), the news of companies not listed, and the bets of prediction markets (« Could
// Jensen Huang's Affair Be the Most Expensive in Human History? »).
const NOISE_AUTHORS = ['Benzinga Insights'];
// The press releases of European exchanges carry their local tickers, which a US stock's may share (ATO: Atos in
// Paris, Atmos Energy in New York).
// ponytail: the exchanges seen so far; add the others as they show.
const NOISE_SECTIONS = ['/markets/private-markets/', '/markets/prediction-markets/', '/markets/paris/', '/markets/oslo/'];
// The first section a URL contains names its category; '/government/' goes to 'other'.
const CATEGORY_OF_SECTION: [string, NewsCategory][] = [
  ['/economics/', 'macro'],
  ['/markets/macro-economic-events/', 'macro'],
  ['/markets/economic-data/', 'macro'],
  ['/crypto/', 'crypto'],
  ['/trading-ideas/', 'movers'],
  ['/analyst-stock-ratings/', 'analyst'],
  ['/markets/', 'markets'],
];
// Alpaca's error codes the trader can act on; any other is shown in Alpaca's words.
const PROBLEMS: Record<number, string> = translated({
  402: msg('Clés Alpaca refusées : vérifie-les dans Réglages › Données.'),
  406: msg('Une autre application utilise déjà ces clés Alpaca, qui n’ouvrent qu’un flux de news. Ferme-la.'),
});

const AlpacaNews = z.object({
  id: z.number().int(),
  headline: z.string().min(1),
  summary: z.string().catch(''),
  url: z.string().catch(''),
  symbols: z.array(z.string()).catch([]),
  author: z.string().catch(''),
  created_at: z.string().optional(),
});
const AlpacaControl = z.object({ T: z.string(), msg: z.string().optional(), code: z.number().optional() });

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
// Benzinga's headlines come HTML-escaped; decoded in one pass, so « &amp;lt; » stays « &lt; ».
const decoded = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? entity;
    const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });

const NONE: ReadonlySet<string> = new Set();

// A headline worth the news tab, or null: a US figure released, one on a stock the trader holds or lists, or one from a
// kept section; never the noise. Its link only when it is a web page's.
export function headlineOf(raw: unknown, now: () => number, followed: ReadonlySet<string> = NONE): NewsItem | null {
  const news = AlpacaNews.safeParse(raw);
  if (!news.success) return null;
  const { id, headline, summary, url, symbols, author, created_at } = news.data;
  const section = url.toLowerCase();
  if (NOISE_AUTHORS.includes(author) || NOISE_SECTIONS.some((noise) => section.includes(noise))) return null;
  const release = isRelease(headline, symbols);
  const wanted =
    release || symbols.some((symbol) => followed.has(symbol)) || KEPT_SECTIONS.some((kept) => section.includes(kept));
  if (!wanted) return null;
  return {
    id,
    headline: decoded(headline),
    summary: decoded(summary),
    url: url.startsWith('https://') ? url : '',
    symbols,
    createdAt: created_at ?? new Date(now()).toISOString(),
    category: release ? 'macro' : (CATEGORY_OF_SECTION.find(([part]) => section.includes(part))?.[1] ?? 'other'),
  };
}

// A stock's own headlines over a window, newest first, for what Hermes sees on its chart: one page of Alpaca's REST API
// (50 at most), the noise left out and counted (`noise`), and those it cannot read or date (`unreadable`); `since`, the
// moment they cover from: the window's start when the page held all of it, else the oldest one it dated, or the
// window's end when it dated none. Bounded in time: a voice turn waits for it.
const STOCK_NEWS_TIMEOUT_MS = 3_000;
export async function stockNews({ key, secret }: { key: string; secret: string }, symbol: string, from: number, to: number, now: () => number, fetcher?: typeof fetch) {
  const url = new URL(NEWS_URL);
  for (const [name, value] of Object.entries({ symbols: symbol, start: new Date(from).toISOString(), end: new Date(to).toISOString(), limit: String(PAGE_SIZE), sort: 'desc' })) url.searchParams.set(name, value);
  const response = await (fetcher ?? fetch)(url, { headers: { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret }, signal: AbortSignal.timeout(STOCK_NEWS_TIMEOUT_MS) });
  if (!response.ok) throw new Error(t('Alpaca a répondu {status}.', { status: response.status }));
  const body = (await response.json()) as { news?: unknown; next_page_token?: string | null };
  const raw = Array.isArray(body.news) ? body.news : [];
  const dated = raw.flatMap((news) => {
    const at = Date.parse(AlpacaNews.safeParse(news).data?.created_at ?? '');
    return Number.isFinite(at) ? [{ news, at }] : [];
  });
  const items = dated.flatMap(({ news }) => headlineOf(news, now, new Set([symbol])) ?? []);
  const since = !body.next_page_token ? from : dated.length > 0 ? Math.min(...dated.map((d) => d.at)) : to;
  return { items, since, noise: dated.length - items.length, unreadable: raw.length - dated.length };
}

type NewsFeedOptions = {
  key: string;
  secret: string;
  // Where the latest headlines are kept between two runs of the engine.
  file: string;
  now: () => number;
  log: (message: string) => void;
  connect?: (url: string) => WebSocket;
  // A page of Alpaca's headlines, newest first, as its REST API lists them, and the token of the next one.
  fetchNews?: (page: string | null) => Promise<{ news: unknown[]; next: string | null }>;
  // How Alpaca's REST API is reached: fetch, or a market of this machine's in the tests.
  fetcher?: typeof fetch;
  // The stocks the open account holds or lists, as Benzinga names them: their headlines pass whatever their section.
  followed?: () => ReadonlySet<string>;
};

export type NewsFeed = ReturnType<typeof createNewsFeed>;

// Alpaca's news stream, held open for the engine's whole run whatever the account: authenticated, subscribed to every
// headline, reconnected after each cut, a little later each time.
export function createNewsFeed({ key, secret, file, now, log, connect = (url) => new WebSocket(url), fetchNews, fetcher, followed = () => NONE }: NewsFeedOptions) {
  let items: NewsItem[] = [];
  try {
    items = (JSON.parse(readFileSync(file, 'utf8')) as NewsItem[]).slice(0, NEWS_KEPT);
  } catch {
    // No headlines kept yet, or unreadable: the news tab starts empty.
  }
  let live = false;
  let problem: string | null = null;
  let socket: WebSocket | null = null;
  let backoff = RECONNECT_MS.min;
  let reconnect: NodeJS.Timeout | null = null;
  let push: NodeJS.Timeout | null = null;
  let closed = false;
  const watchers = new Set<(state: NewsFeedState) => void>();

  const state = (): NewsFeedState => ({ state: live ? 'live' : 'offline', problem, items });
  const notify = () => {
    if (push) clearTimeout(push);
    push = null;
    for (const watcher of watchers) watcher(state());
  };
  const save = () => {
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify(items));
    renameSync(temporary, file);
  };

  // New headlines join the kept ones, newest first, and reach the page together a moment later.
  const add = (fresh: NewsItem[]) => {
    const unseen = fresh.filter((item) => !items.some((known) => known.id === item.id));
    if (unseen.length === 0) return;
    items = [...unseen, ...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, NEWS_KEPT);
    try {
      save();
    } catch (failure) {
      log(`news non gardées sur disque : ${messageOf(failure)}`);
    }
    push ??= setTimeout(notify, PUSH_DELAY_MS);
  };

  const pageOf =
    fetchNews ??
    (async (page: string | null) => {
      const url = new URL(NEWS_URL);
      url.searchParams.set('limit', String(PAGE_SIZE));
      if (page) url.searchParams.set('page_token', page);
      const response = await (fetcher ?? fetch)(url, {
        headers: { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret },
        signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(t('Alpaca a répondu {status}.', { status: response.status }));
      const body = (await response.json()) as { news?: unknown; next_page_token?: string | null };
      return { news: Array.isArray(body.news) ? body.news : [], next: body.next_page_token ?? null };
    });
  // A failing pass is told once, not at each pass until it reads again.
  let readFailing = false;
  // The latest headlines over REST, a page at a time, until `pages` are read or the tab is full.
  const read = async (pages: number) => {
    try {
      let page: string | null = null;
      for (let n = 0; n < pages; n++) {
        const { news, next } = await pageOf(page);
        const mine = followed();
        add(news.flatMap((raw) => headlineOf(raw, now, mine) ?? []));
        if (!next || items.length >= NEWS_KEPT) break;
        page = next;
      }
      readFailing = false;
    } catch (failure) {
      if (!readFailing) log(`news non relues : ${messageOf(failure)}`);
      readFailing = true;
    }
  };

  const receive = (message: unknown) => {
    const control = AlpacaControl.safeParse(message);
    if (!control.success) return;
    const { T, msg, code } = control.data;
    if (T === 'success' && msg === 'connected') socket?.send(JSON.stringify({ action: 'auth', key, secret }));
    else if (T === 'success' && msg === 'authenticated') {
      live = true;
      problem = null;
      backoff = RECONNECT_MS.min;
      socket?.send(JSON.stringify({ action: 'subscribe', news: ['*'] }));
      log('flux ouvert');
      notify();
    } else if (T === 'error') {
      problem = (code !== undefined && PROBLEMS[code]) || `Alpaca : ${msg ?? 'erreur inconnue'}`;
      log(`${problem} (code ${code ?? '?'})`);
      notify();
    } else if (T === 'n') {
      const item = headlineOf(message, now, followed());
      if (item) add([item]);
    }
  };

  const open = () => {
    reconnect = null;
    const ws = connect(STREAM_URL);
    socket = ws;
    ws.onmessage = (event) => {
      try {
        const parsed: unknown = JSON.parse(String(event.data));
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) receive(message);
      } catch (failure) {
        log(`message d'Alpaca illisible : ${messageOf(failure)}`);
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (live) log('flux coupé, reconnexion');
      live = false;
      notify();
      if (closed) return;
      reconnect = setTimeout(open, backoff);
      backoff = Math.min(backoff * 2, RECONNECT_MS.max);
    };
  };
  open();
  const polling = setInterval(() => void read(1), POLL_MS);

  return {
    state,
    // As an account opens, its stocks known: the tab filled back from the latest pages.
    refill: () => read(REFILL_PAGES),
    watch(watcher: (state: NewsFeedState) => void) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    close() {
      closed = true;
      clearInterval(polling);
      if (reconnect) clearTimeout(reconnect);
      if (push) clearTimeout(push);
      socket?.close();
    },
  };
}

const NO_FEED: NewsFeedState = { state: 'off', problem: null, items: [] };

// The news tab's feed under keys given while the engine runs (Réglages › Données): made again from the new keys, its
// watchers carried over and told at once. Without keys, the tab is off.
export function createSwitchableNews(make: () => NewsFeed | null) {
  const watchers = new Set<(state: NewsFeedState) => void>();
  let current: NewsFeed | null = null;
  let unwatch: () => unknown = () => undefined;
  const state = () => current?.state() ?? NO_FEED;
  const remake = () => {
    unwatch();
    current?.close();
    current = make();
    unwatch = current?.watch((next) => watchers.forEach((watcher) => watcher(next))) ?? (() => undefined);
    for (const watcher of watchers) watcher(state());
    void current?.refill();
  };
  current = make();
  unwatch = current?.watch((next) => watchers.forEach((watcher) => watcher(next))) ?? (() => undefined);
  return {
    state,
    refill: () => current?.refill() ?? Promise.resolve(),
    watch(watcher: (state: NewsFeedState) => void) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    close: () => {
      unwatch();
      current?.close();
    },
    // The keys changed: the feed made again from them.
    remake,
  };
}

// The news tab's feed, for the page's live stream: the headlines kept at once, then again at each change.
export const newsLiveFeed =
  (feed: NewsFeed | null): LiveFeed =>
  (send) => {
    send(STREAM_EVENT.news, feed?.state() ?? NO_FEED);
    if (!feed) return () => {};
    const unwatch = feed.watch((state) => send(STREAM_EVENT.news, state));
    return () => void unwatch();
  };
