// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewsCategory, NewsFeedState, NewsItem } from '../../../shared/schemas.ts';
import type * as Api from '../api.ts';
import { NewsPanel, useNews } from './NewsPanel.tsx';

// The engine's stream: the test hands the page the headlines.
const streamed = vi.hoisted(() => ({ news: null as ((data: unknown) => void) | null }));
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  listen: (_event: string, onData: (data: unknown) => void) => {
    streamed.news = onData;
    return () => (streamed.news = null);
  },
}));

const NOW = Date.parse('2026-12-18T16:00:00Z');
const item = (id: number, headline: string, patch: Partial<NewsItem> = {}): NewsItem => ({
  id, headline, summary: '', url: `https://example.com/${id}`, symbols: [], createdAt: new Date(NOW - id * 60_000).toISOString(), category: 'markets' as NewsCategory, ...patch,
});
const CPI = item(90, 'USA CPI (MoM) For Nov. 0.4% Vs 0.3% Est.', { symbols: ['SPY'], category: 'macro', createdAt: new Date(NOW).toISOString() });
const send = (items: NewsItem[], state: NewsFeedState['state'] = 'live', problem: string | null = null) => act(() => streamed.news!({ state, problem, items }));

// A browser's sound and notifications, which jsdom has not.
const tones: number[] = [];
class FakeAudio {
  state = 'suspended';
  currentTime = 0;
  destination = {};
  resume = async () => void (this.state = 'running');
  createOscillator = () => ({ frequency: { value: 0 }, connect: (to: unknown) => to, start: (at: number) => tones.push(at), stop() {} });
  createGain = () => ({ gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (to: unknown) => to });
}
const notified: { title: string; body?: string; onclick?: () => void }[] = [];
class FakeNotification {
  static permission = 'default';
  static requestPermission = vi.fn(async () => (FakeNotification.permission = 'granted'));
  onclick?: () => void;
  body?: string;
  title: string;
  constructor(title: string, options: { body?: string }) {
    this.title = title;
    if (options.body !== undefined) this.body = options.body;
    notified.push(this);
  }
  close() {}
}

const unread = () => Number(screen.getByLabelText('unread').textContent);
function Desk({ shown = true, held = [] as string[], mine = [] as string[] }) {
  const news = useNews(shown);
  return (
    <>
      <output aria-label="unread">{news.unread}</output>
      <NewsPanel news={news} hidden={!shown} mine={new Set([...mine, ...held])} held={new Set(held)} />
    </>
  );
}
const headlines = () => screen.queryAllByRole('link').map((link) => link.textContent);

beforeEach(() => {
  localStorage.clear();
  tones.length = notified.length = 0;
  FakeNotification.permission = 'default';
  vi.stubGlobal('AudioContext', FakeAudio);
  vi.stubGlobal('Notification', FakeNotification);
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the news tab', () => {
  it('lists the headlines with their age, one story told once, and keeps one category or the stocks held', () => {
    render(<Desk held={['NVDA']} mine={['AAPL']} />);
    expect(screen.getByText('Connecting to the news…')).toBeTruthy();
    send([
      item(0, 'Nvidia Raises Its Quarterly Dividend Sharply', { symbols: ['NVDA'] }),
      item(5, 'Nvidia Sharply Raises Its Quarterly Dividend', { symbols: ['NVDA'] }),
      item(125, 'Apple Opens A New Campus In Texas', { symbols: ['AAPL'], category: 'other' }),
      item(3000, 'Oil Falls As Supply Grows', { category: 'macro' }),
    ]);
    expect(headlines()).toEqual(['Nvidia Raises Its Quarterly Dividend Sharply', 'Apple Opens A New Campus In Texas', 'Oil Falls As Supply Grows']);
    expect(screen.getByTitle('Same news repeated within the half hour').textContent).toBe('+1 similar');
    expect(['just now', '2 h', '2 d'].map((age) => screen.getByText(age).textContent)).toEqual(['just now', '2 h', '2 d']);
    expect(screen.getByTitle('In position').textContent).toBe('NVDA');
    expect(screen.getByTitle('In your watchlists').textContent).toBe('AAPL');

    fireEvent.click(screen.getByRole('button', { name: 'Macro' }));
    expect(headlines()).toEqual(['Oil Falls As Supply Grows']);
    fireEvent.click(screen.getByRole('button', { name: 'My positions' }));
    expect(screen.getByText('No news on your open positions.')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Remove the filter'));
    expect(headlines()).toEqual(['Nvidia Raises Its Quarterly Dividend Sharply']);
  });

  it('counts the headlines as unread until the tab is on screen, and remembers the read ones', () => {
    const { rerender, unmount } = render(<Desk shown={false} />);
    send([item(1, 'One'), item(2, 'Two')]);
    expect(unread()).toBe(2);
    rerender(<Desk shown />);
    expect(unread()).toBe(0);
    unmount();
    // Opened again in this browser: only the new one counts.
    render(<Desk shown={false} />);
    send([item(0, 'Three'), item(1, 'One'), item(2, 'Two')]);
    expect(unread()).toBe(1);
  });

  it('rings and notifies for a critical headline once turned on, not for the ones already there nor an ordinary one', async () => {
    render(<Desk held={['NVDA']} />);
    send([item(3, 'Fed Leaves Interest Rates Unchanged At 4.25%-4.50%')]);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Muted' })));
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    // The sound tried at once, for the trader to know it.
    expect(tones).toHaveLength(2);
    expect(notified).toEqual([]);
    tones.length = 0;
    const before = item(3, 'Fed Leaves Interest Rates Unchanged At 4.25%-4.50%');
    send([item(1, 'Oil Falls As Supply Grows'), before]);
    expect([tones, notified]).toEqual([[], []]);
    send([{ ...CPI, summary: 'x'.repeat(300) }, item(1, 'Oil Falls As Supply Grows'), before]);
    expect(notified.map((n) => n.title)).toEqual([CPI.headline]);
    expect(notified[0]!.body).toHaveLength(200);
    expect(tones).toHaveLength(2);
    // The same release told again within the minute: notified, not rung twice.
    const next = item(91, 'Nvidia Halted On News Pending', { symbols: ['NVDA'] });
    send([next, CPI, before]);
    expect(notified).toHaveLength(2);
    expect(tones).toHaveLength(2);
    const open = vi.fn();
    vi.stubGlobal('open', open);
    notified[1]!.onclick!();
    expect(open).toHaveBeenCalledWith(next.url, '_blank', 'noopener');

    // Turned off: silent, and off at the next visit too.
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sound' })));
    act(() => void vi.advanceTimersByTime(61_000));
    send([item(92, 'ECB Cuts Rates By 25 Basis Points'), next, CPI]);
    expect(notified).toHaveLength(2);
    expect(localStorage.getItem('flight-desk:news-alerts')).toBe('0');
  });

  it('says why the stream is cut, and what turns the tab on without keys', () => {
    render(<Desk />);
    send([], 'offline', 'Alpaca answered 403.');
    expect(screen.getByText('Offline')).toBeTruthy();
    expect(screen.getByText('Alpaca answered 403.')).toBeTruthy();
    expect(screen.getByText('Waiting for the first news.')).toBeTruthy();
    send([], 'off');
    expect(screen.getByText(/News off: they need a free Alpaca key\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Add the Alpaca key in Settings › Data/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Muted' })).toBeNull();
  });
});
