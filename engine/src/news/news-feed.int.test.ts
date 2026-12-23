import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNewsFeed, createSwitchableNews, headlineOf, newsLiveFeed, POLL_MS, PUSH_DELAY_MS, stockNews } from './news-feed.ts';
import { STREAM_EVENT } from '../../../shared/api.ts';

const NOW = Date.parse('2026-11-10T15:00:00Z');
const now = () => NOW;

class FakeSocket {
  sent: unknown[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.onclose?.();
  }
  hear(...messages: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(messages) });
  }
}

const news = (id: number, url: string, headline = `Headline ${id}`) => ({
  T: 'n',
  id,
  headline,
  summary: '',
  url,
  symbols: ['AAPL'],
  created_at: '2026-11-10T14:59:00Z',
});

describe('news feed', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'news-'));
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the headlines of the sections that move markets, decoded, with their category', () => {
    expect(headlineOf(news(1, 'https://www.benzinga.com/economics/macro-economic-events/26/11/1/cpi'), now)?.category).toBe('macro');
    expect(headlineOf(news(2, 'https://www.benzinga.com/markets/market-summary/26/11/2/x'), now)?.category).toBe('markets');
    expect(headlineOf(news(12, 'https://www.benzinga.com/markets/economic-data/26/11/12/x'), now)?.category).toBe('macro');
    // A company's story passes for the trader's stocks only.
    expect(headlineOf(news(13, 'https://www.benzinga.com/markets/tech/26/11/13/x'), now)).toBeNull();
    expect(headlineOf(news(13, 'https://www.benzinga.com/markets/tech/26/11/13/x'), now, new Set(['AAPL']))?.category).toBe('markets');
    expect(headlineOf(news(14, 'https://www.benzinga.com/markets/paris/26/11/14/x'), now, new Set(['AAPL']))).toBeNull();
    expect(headlineOf(news(15, 'https://www.benzinga.com/markets/prediction-markets/26/11/15/x'), now, new Set(['AAPL']))).toBeNull();
    expect(headlineOf(news(16, 'https://www.benzinga.com/trading-ideas/movers/26/11/16/x'), now)).toBeNull();
    expect(headlineOf(news(16, 'https://www.benzinga.com/trading-ideas/movers/26/11/16/x'), now, new Set(['AAPL']))?.category).toBe('movers');
    expect(headlineOf(news(17, 'https://www.benzinga.com/analyst-stock-ratings/price-target/26/11/17/x'), now)).toBeNull();
    expect(headlineOf(news(3, 'https://www.benzinga.com/government/26/11/3/x'), now)?.category).toBe('other');
    expect(headlineOf(news(4, 'https://www.benzinga.com/pressreleases/26/11/4/x'), now)).toBeNull();
    // A TV pundit's call is no news.
    expect(headlineOf(news(5, 'https://www.benzinga.com/news/26/11/5/x', 'Jim Cramer likes NVDA'), now)).toBeNull();
    expect(headlineOf(news(6, 'https://www.benzinga.com/markets/market-summary/x', 'S&amp;P &#x2013; &amp;lt;'), now)?.headline).toBe('S&P – &lt;');
    // A link that is not a web page's is dropped.
    expect(headlineOf(news(7, 'javascript:alert(1)//benzinga.com/markets/market-summary/'), now)?.url).toBe('');
    expect(headlineOf({ T: 'n', id: 'x' }, now)).toBeNull();
  });

  it("lets through the trader's stocks and the US releases whatever their section, and never the noise", () => {
    const earnings = { ...news(8, 'https://www.benzinga.com/news/earnings/26/11/8/x', 'CoreWeave Q3 Adj. EPS Beats'), symbols: ['CRWV'] };
    expect(headlineOf(earnings, now)).toBeNull();
    expect(headlineOf(earnings, now, new Set(['CRWV']))).not.toBeNull();
    const cpi = { ...news(9, 'https://www.benzinga.com/quote/SPY', 'USA CPI (MoM) For Oct. 0.4% Vs 0.3% Est.'), symbols: ['SPY'] };
    expect(headlineOf(cpi, now)?.category).toBe('macro');
    const list = { ...news(10, 'https://www.benzinga.com/trading-ideas/movers/26/11/10/x', '12 Energy Stocks Moving'), author: 'Benzinga Insights', symbols: ['CRWV'] };
    expect(headlineOf(list, now, new Set(['CRWV']))).toBeNull();
    expect(headlineOf(news(11, 'https://www.benzinga.com/markets/private-markets/26/11/11/x'), now)).toBeNull();
  });

  it('authenticates, subscribes, pushes new headlines together, keeps them across runs and reconnects after a cut', () => {
    const sockets: FakeSocket[] = [];
    const file = join(dir, 'news.json');
    const log = vi.fn();
    const open = () =>
      createNewsFeed({
        key: 'k',
        secret: 's',
        file,
        now,
        log,
        connect: () => sockets[sockets.push(new FakeSocket()) - 1] as unknown as WebSocket,
        fetchNews: async () => ({ news: [], next: null }),
      });
    const feed = open();
    const pushes: string[][] = [];
    feed.watch((state) => pushes.push([state.state, ...state.items.map((i) => String(i.id))]));

    const socket = sockets[0]!;
    socket.hear({ T: 'success', msg: 'connected' });
    expect(socket.sent).toEqual([{ action: 'auth', key: 'k', secret: 's' }]);
    socket.hear({ T: 'success', msg: 'authenticated' });
    expect(socket.sent[1]).toEqual({ action: 'subscribe', news: ['*'] });
    expect(pushes).toEqual([['live']]);

    socket.hear(news(1, 'https://www.benzinga.com/markets/market-summary/a'), news(2, 'https://www.benzinga.com/pressreleases/b'));
    socket.hear(news(3, 'https://www.benzinga.com/markets/market-summary/c'), news(1, 'https://www.benzinga.com/markets/market-summary/a'));
    expect(pushes).toHaveLength(1);
    vi.advanceTimersByTime(PUSH_DELAY_MS);
    expect(pushes[1]).toEqual(['live', '3', '1']);

    socket.hear({ T: 'error', code: 406, msg: 'connection limit exceeded' });
    expect(feed.state().problem).toMatch(/utilise déjà ces clés Alpaca/);
    socket.close();
    expect(feed.state().state).toBe('offline');
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
    feed.close();

    // The next run starts from the headlines kept.
    const next = open();
    expect(next.state().items.map((i) => i.id)).toEqual([3, 1]);
    next.close();
    expect(log.mock.calls.map(([message]) => message)).toEqual(['flux ouvert', expect.stringMatching(/utilise déjà ces clés Alpaca/), 'flux coupé, reconnexion']);
  });

  it('fills the tab back from the latest pages as an account opens, then reads the first one regularly', async () => {
    const socket = new FakeSocket();
    const summary = (id: number) => news(id, `https://www.benzinga.com/markets/market-summary/${id}`);
    const answers = [
      // The refill: page after page, until there is no next one.
      { page: null, news: [summary(2), news(9, 'https://www.benzinga.com/pressreleases/x')], next: 'p2' },
      { page: 'p2', news: [{ ...summary(4), created_at: '2026-11-10T14:00:00Z' }], next: null },
      // A later pass: the first page alone, without the headlines the stream already gave.
      { page: null, news: [summary(3), summary(2)], next: 'p2' },
    ];
    const log = vi.fn();
    const fetchNews = vi.fn(async (page: string | null) => {
      const answer = answers.shift();
      if (!answer) throw new Error('Alpaca a répondu 500');
      expect(page).toBe(answer.page);
      return answer;
    });
    const feed = createNewsFeed({ key: 'k', secret: 's', file: join(dir, 'news.json'), now, log, connect: () => socket as unknown as WebSocket, fetchNews });
    await feed.refill();
    expect(feed.state().items.map((i) => i.id)).toEqual([2, 4]);
    socket.hear({ ...summary(3), created_at: '2026-11-10T14:59:30Z' });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(fetchNews).toHaveBeenCalledTimes(3);
    expect(feed.state().items.map((i) => i.id)).toEqual([3, 2, 4]);
    // A failing pass is told once.
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(log.mock.calls).toEqual([['news non relues : Alpaca a répondu 500']]);
    feed.close();
  });
});

const news1 = news(1, 'https://www.benzinga.com/economics/macro-economic-events/26/11/1/cpi');

describe('news feed, the rough edges', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'news-'));
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it('says a message it cannot read, ignores one it does not know, and keeps headlines it cannot save', () => {
    const socket = new FakeSocket();
    const log = vi.fn();
    // A folder that does not exist: the headlines stay in memory.
    const feed = createNewsFeed({ key: 'k', secret: 's', file: join(dir, 'missing', 'news.json'), now, log, connect: () => socket as unknown as WebSocket, fetchNews: async () => ({ news: [], next: null }) });
    socket.onmessage?.({ data: '{not json' });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/message d'Alpaca illisible/));
    socket.hear({ T: 'subscription', news: ['*'] }, { unexpected: true });
    socket.hear(news(1, 'https://www.benzinga.com/markets/market-summary/1'));
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/news non gardées sur disque/));
    expect(feed.state().items.map((i) => i.id)).toEqual([1]);
    feed.close();
  });

  it('closes for good: no reconnection, no polling, and a socket replaced says nothing once cut', async () => {
    const sockets: FakeSocket[] = [];
    const fetchNews = vi.fn(async () => ({ news: [], next: null }));
    const feed = createNewsFeed({ key: 'k', secret: 's', file: join(dir, 'news.json'), now, log: () => undefined, connect: () => sockets[sockets.push(new FakeSocket()) - 1] as unknown as WebSocket, fetchNews });
    const pushes: unknown[] = [];
    const unwatch = feed.watch((state) => pushes.push(state));
    unwatch();
    feed.close();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(sockets).toHaveLength(1);
    expect(fetchNews).not.toHaveBeenCalled();
    expect(pushes).toEqual([]);
  });

  it('reads Alpaca over the network by default, with its keys, and says when it refuses', async () => {
    const asked: { url: string; key: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL, init: RequestInit) => {
        asked.push({ url: String(url), key: new Headers(init.headers).get('APCA-API-KEY-ID') });
        return new Response(JSON.stringify({ news: [news(5, 'https://www.benzinga.com/markets/market-summary/5')], next_page_token: null }));
      }),
    );
    const log = vi.fn();
    const feed = createNewsFeed({ key: 'the-key', secret: 's', file: join(dir, 'news.json'), now, log, connect: () => new FakeSocket() as unknown as WebSocket });
    await feed.refill();
    expect(asked[0]).toMatchObject({ key: 'the-key' });
    expect(asked[0]!.url).toMatch(/limit=/);
    expect(feed.state().items.map((i) => i.id)).toEqual([5]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    await feed.refill();
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/Alpaca a répondu 401/));
    feed.close();
  });

  it("reads a stock's own headlines over a window, the noise left out, and says how far back a full page reached", async () => {
    const asked: URL[] = [];
    const page = (next: string | null) =>
      vi.fn(async (url: URL) => {
        asked.push(url);
        const older = { ...news(7, 'https://www.benzinga.com/news/26/11/7/x'), created_at: '2026-11-03T10:00:00Z' };
        return new Response(JSON.stringify({ news: [news(6, 'https://www.benzinga.com/analyst-stock-ratings/6'), { ...news(8, 'https://www.benzinga.com/x'), author: 'Benzinga Insights' }, older], next_page_token: next }));
      });
    const from = Date.parse('2026-11-01T00:00:00Z');
    vi.stubGlobal('fetch', page(null));
    const all = await stockNews({ key: 'k', secret: 's' }, 'AAPL', from, NOW, now);
    expect(Object.fromEntries(asked[0]!.searchParams)).toEqual({ symbols: 'AAPL', start: '2026-11-01T00:00:00.000Z', end: '2026-11-10T15:00:00.000Z', limit: '50', sort: 'desc' });
    expect(all).toEqual({ items: [expect.objectContaining({ id: 6, category: 'analyst' }), expect.objectContaining({ id: 7 })], since: from, noise: 1, unreadable: 0 });
    // More than a page in the window: what was read starts at its oldest headline.
    vi.stubGlobal('fetch', page('next'));
    expect((await stockNews({ key: 'k', secret: 's' }, 'AAPL', from, NOW, now)).since).toBe(Date.parse('2026-11-03T10:00:00Z'));
    // The last item undated or unreadable: counted, never given a time, and the coverage stops at the oldest one dated.
    const undated = { ...news(9, 'https://www.benzinga.com/news/9'), created_at: undefined };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ news: [news(6, 'https://www.benzinga.com/analyst-stock-ratings/6'), { id: 'x' }, undated], next_page_token: 'next' }))));
    expect(await stockNews({ key: 'k', secret: 's' }, 'AAPL', from, NOW, now)).toEqual({ items: [expect.objectContaining({ id: 6 })], since: Date.parse('2026-11-10T14:59:00Z'), noise: 0, unreadable: 2 });
    // A page with more to read and none dated covers nothing.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ news: [], next_page_token: 'next' }))));
    expect((await stockNews({ key: 'k', secret: 's' }, 'AAPL', from, NOW, now)).since).toBe(NOW);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    await expect(stockNews({ key: 'k', secret: 's' }, 'AAPL', from, NOW, now)).rejects.toThrow(/Alpaca a répondu 403/);
  });

  it('goes from off to live as the keys are given, the page told at each change, and back off without them', () => {
    let made: FakeSocket | null = null;
    const news = createSwitchableNews(() => made && createNewsFeed({ key: 'k', secret: 's', file: join(dir, 'news.json'), now, log: () => undefined, connect: () => made as unknown as WebSocket, fetchNews: async () => ({ news: [], next: null }) }));
    const told: string[] = [];
    const stop = news.watch((state) => told.push(state.state));
    expect(news.state()).toEqual({ state: 'off', problem: null, items: [] });
    // The keys given: the same watcher hears the new feed, first as it is made, then once it is live.
    const first = (made = new FakeSocket());
    news.remake();
    first.hear({ T: 'success', msg: 'connected' }, { T: 'success', msg: 'authenticated' }, { T: 'subscription', news: ['*'] });
    expect(told[0]).toBe('offline');
    expect(told.at(-1)).toBe('live');
    // Taken back: off again, and the feed replaced says nothing more.
    made = null;
    news.remake();
    expect(told.at(-1)).toBe('off');
    const heard = told.length;
    first.hear(news1);
    vi.advanceTimersByTime(PUSH_DELAY_MS * 2);
    expect(told).toHaveLength(heard);
    stop();
    news.close();
  });

  it('feeds the page an empty tab without Alpaca, and the headlines as they change with it', () => {
    const sent: [string, unknown][] = [];
    newsLiveFeed(null)((event, data) => sent.push([event, data]))();
    expect(sent).toEqual([[STREAM_EVENT.news, { state: 'off', problem: null, items: [] }]]);

    const socket = new FakeSocket();
    const feed = createNewsFeed({ key: 'k', secret: 's', file: join(dir, 'news.json'), now, log: () => undefined, connect: () => socket as unknown as WebSocket, fetchNews: async () => ({ news: [], next: null }) });
    const got: unknown[] = [];
    const stop = newsLiveFeed(feed)((_event, data) => got.push(data));
    socket.hear({ T: 'success', msg: 'connected' }, { T: 'success', msg: 'authenticated' });
    expect(got.length).toBeGreaterThanOrEqual(2);
    stop();
    feed.close();
  });
});
