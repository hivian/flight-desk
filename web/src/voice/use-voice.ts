import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { VoiceEvent, type DeskCommand } from '../../../shared/desk-voice.ts';
import { msg, t } from '../../../shared/i18n.ts';
import type { ChartView } from '../../../shared/schemas.ts';
import { ApiError, listen, parse } from '../api.ts';
import { toSpeechRate, turnTaker, type VoiceEnd, type VoiceState } from './speech.ts';

// Talking with Hermes at the desk, by one key (Cmd+E): it opens the voice and listens, sends what the trader said, and
// cuts Hermes off to listen again; Escape closes it. Each turn goes to the engine with the chart on screen, and his
// voice comes back as it is made. While he thinks the microphone is not heard. The trader may send at his pauses
// instead (Settings): then he talking over Hermes cuts him off, his words the next question.
// What he heard and what he did on the desk come back on the live stream, for this page's conversation alone: the
// words shown, each command carried out on the page and shown as a card.
// The shortcut as the trader's keyboard names it: Cmd on a Mac, Ctrl elsewhere (both work everywhere).
export const VOICE_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘E' : 'Ctrl+E';
// A card under the bar: something done on the desk (done), or an order prepared that waits for the trader (prepared).
// `open`: the page what was done leads to (a note kept: the journal), opened from the card.
export type VoiceCard = { id: number; text: string; tone: 'done' | 'prepared'; open?: 'journal' };

const MIC_REFUSED = msg('Micro refusé : autorise-le pour le poste dans le navigateur.');
const NO_DEVICE = msg('Aucun micro trouvé : branches-en un, ou choisis-le dans le navigateur.');
const MIC_BUSY = msg('Le micro est pris par une autre application.');
const NOT_SECURE = msg('Pas de micro sur une page en HTTP : le navigateur ne l’ouvre qu’en HTTPS, ou sur localhost.');
const NO_MIC = msg('Pas de micro utilisable : {error}');
// Why the browser gave no microphone, said to the trader.
export function micFailure(failure: unknown): string {
  const name = failure instanceof DOMException ? failure.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return t(MIC_REFUSED);
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t(NO_DEVICE);
  if (name === 'NotReadableError') return t(MIC_BUSY);
  return t(NO_MIC, { error: failure instanceof Error ? failure.message : String(failure) });
}
// The voice's audio is played a hair ahead, so that the chunks join without a click.
const LEAD_S = 0.05;
// The cards shown at once, and how long each stays: an order prepared stays until it is surely seen.
const MAX_CARDS = 4;
const CARD_MS = { done: 10_000, prepared: 30_000 };
const PREPARING: ReadonlySet<DeskCommand['kind']> = new Set(['plan', 'order', 'move', 'cancel']);

// The page's own id, sent with a message typed to Hermes: what he does on the desk as he answers comes back to it. Not
// randomUUID, which a page in plain HTTP does not have.
export const PAGE_ID = `page-${Date.now()}-${Math.random()}`;

// Hermes' commands while he answers a message typed on this page, carried out as those of a voice turn are.
export function usePageCommands(onCommand: (command: DeskCommand) => void) {
  const carryOut = useEffectEvent(onCommand);
  useEffect(
    () =>
      listen<unknown>(STREAM_EVENT.voice, (data) => {
        const event = VoiceEvent.safeParse(data);
        if (event.success && event.data.kind === 'command' && event.data.session === PAGE_ID) carryOut(event.data.command);
      }),
    [],
  );
}

type Live = {
  context: AudioContext;
  stream: MediaStream;
  mic: AnalyserNode;
  out: AnalyserNode;
  speaker: GainNode;
  session: string;
  turn: AbortController | null;
  sources: AudioBufferSourceNode[];
  turns: ReturnType<typeof turnTaker>;
};

export function useVoice(view: () => ChartView, onCommand: (command: DeskCommand) => void = () => undefined, end: VoiceEnd = 'key') {
  const [state, setShown] = useState<VoiceState>('off');
  const [error, setError] = useState<string | null>(null);
  const [heard, setHeard] = useState<string | null>(null);
  const [cards, setCards] = useState<VoiceCard[]>([]);
  const nextCard = useRef(0);
  const live = useRef<Live | null>(null);
  // The state as the microphone's callback reads it, between renders.
  const now = useRef<VoiceState>('off');
  const setState = (next: VoiceState) => {
    now.current = next;
    setShown(next);
  };
  const viewNow = useRef(view);
  const commandNow = useRef(onCommand);
  const endNow = useRef(end);
  useEffect(() => {
    viewNow.current = view;
    commandNow.current = onCommand;
    endNow.current = end;
  });

  const card = (text: string, tone: VoiceCard['tone'], open?: VoiceCard['open']) => {
    const id = nextCard.current++;
    setCards((shown) => [...shown, { id, text, tone, ...(open ? { open } : {}) }].slice(-MAX_CARDS));
    setTimeout(() => setCards((shown) => shown.filter((each) => each.id !== id)), CARD_MS[tone]);
  };
  // The turn's news on the live stream, kept to this page's conversation: another tab's is not ours.
  const talking = state !== 'off';
  useEffect(() => {
    if (!talking) return;
    return listen<unknown>(STREAM_EVENT.voice, (data) => {
      const event = VoiceEvent.safeParse(data);
      if (!event.success || event.data.session !== live.current?.session) return;
      const news = event.data;
      if (news.kind === 'heard') return setHeard(news.text);
      if (news.kind === 'done') return card(news.text, 'done', news.open);
      commandNow.current(news.command);
      card(news.text, PREPARING.has(news.command.kind) ? 'prepared' : 'done');
    });
  }, [talking]);

  // Hermes silenced: his turn stopped wherever it is, the voice already sent to the speaker dropped.
  const hush = (current: Live) => {
    current.turn?.abort();
    current.turn = null;
    for (const source of current.sources) source.stop();
    current.sources = [];
  };
  // A step of the conversation carried out: Hermes cut off, the trader's words sent, or the state that follows shown.
  const step = (current: Live, { state: next, speech, cut }: ReturnType<Live['turns']['key']>) => {
    if (cut) hush(current);
    if (speech) void turn(current, speech);
    else if (next !== now.current) {
      // The last turn's failure is over once he speaks again.
      setError(null);
      setState(next);
    }
  };

  const close = () => {
    const current = live.current;
    live.current = null;
    if (current) {
      hush(current);
      for (const track of current.stream.getTracks()) track.stop();
      void current.context.close();
    }
    setState('off');
    setError(null);
    setHeard(null);
    setCards([]);
  };

  // His answer, played as it arrives: 16-bit PCM at the rate the engine names.
  const play = async (current: Live, response: Response, signal: AbortSignal) => {
    const rate = Number(response.headers.get('x-audio-rate'));
    const reader = response.body!.getReader();
    let next = current.context.currentTime + LEAD_S;
    let carry: Uint8Array = new Uint8Array(0);
    setState('speaking');
    for (;;) {
      const { done, value } = await reader.read();
      if (done || live.current !== current || signal.aborted) break;
      const bytes = new Uint8Array(carry.length + value.length);
      bytes.set(carry);
      bytes.set(value, carry.length);
      const even = bytes.length - (bytes.length % 2);
      carry = bytes.slice(even);
      if (even === 0) continue;
      const samples = new Int16Array(bytes.buffer, 0, even / 2);
      const buffer = current.context.createBuffer(1, samples.length, rate);
      buffer.getChannelData(0).set(Float32Array.from(samples, (s) => s / 32_768));
      const source = current.context.createBufferSource();
      source.buffer = buffer;
      source.connect(current.speaker);
      next = Math.max(next, current.context.currentTime + LEAD_S);
      source.start(next);
      next += buffer.duration;
      current.sources.push(source);
      source.onended = () => (current.sources = current.sources.filter((s) => s !== source));
    }
    // Back to listening once the last word has been said, or at once when the trader cuts him off.
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, next - current.context.currentTime) * 1000);
      signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
    });
  };

  const turn = async (current: Live, speech: Int16Array<ArrayBuffer>) => {
    const query = new URLSearchParams({ session: current.session, view: JSON.stringify(viewNow.current()) });
    const mine = new AbortController();
    current.turn = mine;
    setState('thinking');
    setError(null);
    try {
      const response = await fetch(`${API.voiceTurn}?${query}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: speech, signal: mine.signal });
      if (response.status === 200) await play(current, response, mine.signal);
      else await parse(response);
    } catch (failure) {
      if (live.current === current && !mine.signal.aborted) setError(failure instanceof ApiError ? failure.message : t('Le moteur ne répond pas.'));
    }
    // The bar closed, or the trader's next question already asked over this answer.
    if (live.current !== current || current.turn !== mine) return;
    current.turn = null;
    setState(endNow.current === 'key' ? 'waiting' : 'listening');
  };

  const open = async () => {
    // A page reached in plain HTTP over the network has no microphone at all, nor the audio worklet.
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return setError(t(NOT_SECURE));
    // Made in the key press itself: a browser lets sound start only from a gesture of the trader.
    const context = new AudioContext();
    setState('opening');
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      await context.audioWorklet.addModule('/mic-worklet.js');
      // Closed again before the browser answered.
      if (now.current !== 'opening') {
        for (const track of stream.getTracks()) track.stop();
        void context.close();
        return;
      }
    } catch (failure) {
      void context.close();
      setState('off');
      setError(micFailure(failure));
      return;
    }
    const source = context.createMediaStreamSource(stream);
    // No output: a node that only listens, which the browser still runs.
    const capture = new AudioWorkletNode(context, 'desk-mic', { numberOfOutputs: 0 });
    const mic = context.createAnalyser();
    const out = context.createAnalyser();
    const speaker = context.createGain();
    source.connect(capture);
    source.connect(mic);
    speaker.connect(context.destination);
    speaker.connect(out);
    const current: Live = { context, stream, mic, out, speaker, session: crypto.randomUUID(), turn: null, sources: [], turns: turnTaker(() => endNow.current) };
    live.current = current;
    capture.port.onmessage = (event: MessageEvent<Float32Array>) => step(current, current.turns.mic(now.current, toSpeechRate(event.data, context.sampleRate)));
    step(current, current.turns.opened());
  };

  // Cmd+E, or the bar's button: the voice opened, what was said sent, or Hermes cut off to listen.
  const talk = () => {
    const current = live.current;
    if (current) step(current, current.turns.key(now.current));
    else if (now.current === 'off') void open();
  };

  // The bar closed with the page.
  useEffect(() => close, []);

  return {
    state,
    error,
    heard,
    cards,
    // The conversation's id, which the engine's news names.
    session: () => live.current?.session ?? null,
    // What the bar draws: the trader's voice while he is listened to, Hermes' while he answers.
    analyser: () => (state === 'speaking' ? live.current?.out : state === 'listening' ? live.current?.mic : null) ?? null,
    talk,
    close,
  };
}

// Cmd+E and Escape, on any page. Escape closes the voice unless something else takes it: a modal dialog or a menu
// open, or a handler that marks it taken (a drawing let go, the chart's menu or the Hermes window closed).
export function useVoiceKeys(voice: Pick<ReturnType<typeof useVoice>, 'state' | 'error' | 'talk' | 'close'>, allowed: boolean) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!allowed) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'e') {
      event.preventDefault();
      // Held down, the key repeats: one press, one step.
      if (!event.repeat) voice.talk();
      return;
    }
    if (event.key !== 'Escape' || (voice.state === 'off' && !voice.error) || document.querySelector('dialog:modal, :popover-open')) return;
    // Once every other handler has had it.
    setTimeout(() => event.defaultPrevented || voice.close());
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
