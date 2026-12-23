// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { ChartView } from '../../../shared/schemas.ts';
import type * as Api from '../api.ts';
import type { VoiceEnd } from './speech.ts';
import { PAGE_ID, usePageCommands, useVoice } from './use-voice.ts';

const streamed = vi.hoisted(() => ({ voice: null as ((data: unknown) => void) | null }));
vi.mock('../api.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  listen: (_event: string, onData: (data: unknown) => void) => {
    streamed.voice = onData;
    return () => (streamed.voice = null);
  },
}));

// The browser's sound: a microphone the test speaks into, a speaker that keeps what it is given.
const RATE = 16_000;
let mic: ((event: { data: Float32Array }) => void) | null;
let played: { samples: number[]; stopped: boolean }[];
let track: { stop: ReturnType<typeof vi.fn> };
let closed: number;
const node = () => ({ connect: () => undefined });
class FakeAudio {
  sampleRate = RATE;
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: async () => undefined };
  createMediaStreamSource = node;
  createAnalyser = () => ({ ...node(), fftSize: 256 });
  createGain = node;
  createBuffer = (_channels: number, length: number, rate: number) => {
    const data = new Float32Array(length);
    return { duration: length / rate, getChannelData: () => data, data };
  };
  createBufferSource = () => {
    const sound = { samples: [] as number[], stopped: false };
    const source = {
      buffer: null as unknown as { data: Float32Array },
      connect: () => undefined,
      start: () => {
        sound.samples = Array.from(source.buffer.data, (v) => Math.round(v * 32_768));
        played.push(sound);
      },
      stop: () => (sound.stopped = true),
      onended: null,
    };
    return source;
  };
  close = async () => void closed++;
}
class FakeWorklet {
  port = { set onmessage(listener: typeof mic) { mic = listener; } };
}
const say = (seconds: number, level: number) => act(() => mic!({ data: new Float32Array(RATE * seconds).map((_, i) => (i % 2 ? level : -level)) }));
const pcm = (...samples: number[]) => new Uint8Array(new Int16Array(samples).buffer);
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

type Turn = { url: URL; bytes: number; signal: AbortSignal; answer: (response: Response) => void };
let turns: Turn[];
const VIEW: ChartView = { symbol: 'NVDA', period: '1D', session: 'regular', visible: null, indicators: [], shownAnalysis: null };
const open = async (end: VoiceEnd = 'key') => {
  const onCommand = vi.fn();
  const hook = renderHook(() => useVoice(() => VIEW, onCommand, end));
  act(() => hook.result.current.talk());
  await settle();
  return { voice: () => hook.result.current, onCommand, unmount: hook.unmount };
};

beforeEach(() => {
  vi.useFakeTimers();
  mic = null;
  played = [];
  turns = [];
  closed = 0;
  track = { stop: vi.fn() };
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AudioContext', FakeAudio);
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  vi.stubGlobal('navigator', { language: 'fr-FR', languages: ['fr-FR'], platform: 'MacIntel', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => new Promise<Response>((answer, fail) => {
      const signal = init.signal!;
      signal.addEventListener('abort', () => fail(new DOMException('', 'AbortError')));
      turns.push({ url: new URL(url, 'http://desk'), bytes: (init.body as Int16Array).byteLength, signal, answer });
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a conversation with Hermes', () => {
  it('listens, sends on the key what was said with the chart on screen, plays the answer and waits for the key', async () => {
    const { voice } = await open();
    expect(voice().state).toBe('listening');
    expect(voice().analyser()).not.toBeNull();
    say(1, 0.3);
    // His pauses send nothing: he sends by the key.
    say(3, 0);
    expect(turns).toEqual([]);
    act(() => voice().talk());
    expect(voice().state).toBe('thinking');
    expect(turns).toHaveLength(1);
    expect(turns[0]!.url.pathname).toBe(API.voiceTurn);
    expect(turns[0]!.url.searchParams.get('session')).toBe(voice().session());
    expect(JSON.parse(turns[0]!.url.searchParams.get('view')!)).toEqual(VIEW);
    expect(turns[0]!.bytes).toBeGreaterThanOrEqual(2 * RATE);

    let sound!: ReadableStreamDefaultController<Uint8Array>;
    turns[0]!.answer(new Response(new ReadableStream({ start: (c) => void (sound = c) }), { status: 200, headers: { 'x-audio-rate': '4' } }));
    await settle();
    expect(voice().state).toBe('speaking');
    // A sample cut in two by the network is put together again.
    const whole = pcm(100, -200, 300, 400);
    sound.enqueue(whole.slice(0, 3));
    await settle();
    sound.enqueue(whole.slice(3));
    await settle();
    expect(played.flatMap((p) => p.samples)).toEqual([100, -200, 300, 400]);
    sound.close();
    // Four samples at four a second: still speaking until the last is said.
    await settle(500);
    expect(voice().state).toBe('speaking');
    await settle(1000);
    expect(voice().state).toBe('waiting');
  });

  it('cut off by the key, drops his voice and listens again; closed, gives the microphone back', async () => {
    const { voice } = await open();
    say(1, 0.3);
    act(() => voice().talk());
    turns[0]!.answer(new Response(new ReadableStream({ start: (c) => c.enqueue(pcm(1, 2, 3, 4)) }), { status: 200, headers: { 'x-audio-rate': '1' } }));
    await settle();
    expect(voice().state).toBe('speaking');
    act(() => voice().talk());
    expect(voice().state).toBe('listening');
    expect(turns[0]!.signal.aborted).toBe(true);
    expect(played.every((p) => p.stopped)).toBe(true);
    await settle(10_000);
    // The answer cut off does not take the state back when it ends.
    expect(voice().state).toBe('listening');
    act(() => voice().close());
    expect(voice().state).toBe('off');
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(closed).toBe(1);
    expect(voice().session()).toBeNull();
  });

  it('says why a turn failed and stays open; nothing said sends nothing', async () => {
    const { voice } = await open();
    act(() => voice().talk());
    expect(turns).toEqual([]);
    expect(voice().state).toBe('waiting');
    act(() => voice().talk());
    say(1, 0.3);
    act(() => voice().talk());
    turns[0]!.answer(new Response(JSON.stringify({ error: 'Hermes ne répond pas.' }), { status: 503 }));
    await settle();
    expect(voice()).toMatchObject({ state: 'waiting', error: 'Hermes ne répond pas.' });
    // He speaks again: the failure is over, and he sees that he is listened to.
    act(() => voice().talk());
    expect(voice()).toMatchObject({ state: 'listening', error: null });
    say(1, 0.3);
    act(() => voice().talk());
    expect(turns).toHaveLength(2);
  });

  it('sent by the silence, takes the pause as the end, and the trader’s voice over Hermes’ as the next question', async () => {
    const { voice } = await open('silence');
    say(1, 0.3);
    say(1.5, 0);
    expect(turns).toHaveLength(1);
    turns[0]!.answer(new Response(new ReadableStream({ start: (c) => c.enqueue(pcm(1, 2, 3, 4)) }), { status: 200, headers: { 'x-audio-rate': '1' } }));
    await settle();
    say(0.5, 0.3);
    expect(voice().state).toBe('listening');
    expect(turns[0]!.signal.aborted).toBe(true);
    say(1.5, 0);
    expect(turns).toHaveLength(2);
  });

  it('shows what was heard and done, carries out a command, and leaves another tab’s conversation alone', async () => {
    const { voice, onCommand } = await open();
    const session = voice().session()!;
    const command = { kind: 'order', symbol: 'NVDA', side: 'LONG', orderType: 'MKT', price: null, qty: 5 };
    const tell = (event: object) => act(() => streamed.voice!({ session, ...event }));
    tell({ session: 'another-tab', kind: 'heard', text: 'Pas pour nous' });
    tell({ session: 'another-tab', kind: 'command', command, text: 'Pas pour nous' });
    expect([voice().heard, voice().cards, onCommand.mock.calls]).toEqual([null, [], []]);
    tell({ kind: 'heard', text: 'Achète cinq Nvidia' });
    tell({ kind: 'command', command, text: 'Ordre préparé' });
    tell({ kind: 'done', text: 'Note gardée', open: 'journal' });
    expect(voice().heard).toBe('Achète cinq Nvidia');
    expect(onCommand.mock.calls).toEqual([[command]]);
    expect(voice().cards.map(({ text, tone, open: page }) => [text, tone, page])).toEqual([['Ordre préparé', 'prepared', undefined], ['Note gardée', 'done', 'journal']]);
    // An order prepared stays longer: it waits for the trader.
    await settle(10_000);
    expect(voice().cards.map((c) => c.text)).toEqual(['Ordre préparé']);
    await settle(20_000);
    expect(voice().cards).toEqual([]);
  });
});

describe('a message typed to Hermes', () => {
  it('has what he does on the desk carried out by the page it was typed on, and by no other', () => {
    const carried = vi.fn();
    renderHook(() => usePageCommands(carried));
    const command = { kind: 'show', period: '1h' };
    act(() => streamed.voice?.({ kind: 'command', session: 'another-page', command, text: '1h' }));
    act(() => streamed.voice?.({ kind: 'heard', session: PAGE_ID, text: 'Passe en une heure' }));
    expect(carried).not.toHaveBeenCalled();
    act(() => streamed.voice?.({ kind: 'command', session: PAGE_ID, command, text: '1h' }));
    expect(carried).toHaveBeenCalledExactlyOnceWith(command);
  });
});
