import type { Bar, OpenPosition, Period } from '../../../shared/schemas.ts';
import { language, t } from '../../../shared/i18n.ts';
import { deskTimeZone } from '../../../shared/time.ts';
import { DESK_CLOCK } from '../mcp/common.ts';
import { wyoming, type WyomingAddress } from './wyoming.ts';

// The desk's spoken conversation with Hermes: the trader's words to text (Canary), the text and the chart on screen to
// Hermes' desk profile, his answer to speech as it is written (Pocket TTS, one sentence at a time).
export const MIC_RATE = 16_000;
const MIC_FORMAT = { rate: MIC_RATE, width: 2, channels: 1 };
// Audio sent to the ears by the second, as Home Assistant does.
const CHUNK_BYTES = MIC_RATE * 2;

export type HermesVoice = { url: string; key: string };
type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

// Canary hears a long turn badly: past some 30 s it drops whole sentences and slows (60 s took it 26 to 32 s and lost a
// fifth of the words). A turn goes to it in pieces of 15 s at most, each cut in its quietest 300 ms between 6 and 15 s,
// a pause between two sentences most of the time: 60 s then took 13 to 16 s, nothing lost.
const FRAME_BYTES = (MIC_RATE / 50) * 2; // 20 ms
const PIECE_FRAMES = 15 * 50;
const SHORTEST_PIECE_FRAMES = 6 * 50;
const CUT_FRAMES = 15;

export function speechPieces(pcm: Buffer): Buffer[] {
  const energy = Array.from({ length: Math.floor(pcm.length / FRAME_BYTES) }, (_, frame) => {
    let sum = 0;
    for (let at = frame * FRAME_BYTES; at < (frame + 1) * FRAME_BYTES; at += 2) sum += pcm.readInt16LE(at) ** 2;
    return sum;
  });
  const pieces: Buffer[] = [];
  let start = 0;
  while (energy.length - start > PIECE_FRAMES) {
    let cut = start + PIECE_FRAMES;
    let quietest = Infinity;
    for (let from = start + SHORTEST_PIECE_FRAMES; from + CUT_FRAMES <= start + PIECE_FRAMES; from++) {
      const level = energy.slice(from, from + CUT_FRAMES).reduce((a, b) => a + b, 0);
      if (level < quietest) [quietest, cut] = [level, from + Math.floor(CUT_FRAMES / 2)];
    }
    pieces.push(pcm.subarray(start * FRAME_BYTES, cut * FRAME_BYTES));
    start = cut;
  }
  return [...pieces, pcm.subarray(start * FRAME_BYTES)];
}

export async function transcribe(stt: WyomingAddress, pcm: Buffer, signal: AbortSignal): Promise<string> {
  const heard: string[] = [];
  for (const piece of speechPieces(pcm)) heard.push(await hear(stt, piece, signal));
  return heard.filter(Boolean).join(' ');
}

async function hear(stt: WyomingAddress, pcm: Buffer, signal: AbortSignal): Promise<string> {
  const ears = wyoming(stt, signal);
  try {
    // In the desk's language: the trader speaks the one his desk is in.
    ears.send('transcribe', { language: language() });
    ears.send('audio-start', MIC_FORMAT);
    for (let at = 0; at < pcm.length; at += CHUNK_BYTES) ears.send('audio-chunk', MIC_FORMAT, pcm.subarray(at, at + CHUNK_BYTES));
    ears.send('audio-stop');
    for (;;) {
      const event = await ears.next();
      if (event.type === 'transcript') return typeof event.data.text === 'string' ? event.data.text.trim() : '';
    }
  } finally {
    ears.close();
  }
}

// Hermes' answer as it is written: the content of an OpenAI-format stream; his tool progress, sent as events of their
// own, carries no content and is skipped.
export async function* ask({ url, key }: HermesVoice, messages: readonly ChatMessage[], signal: AbortSignal): AsyncGenerator<string> {
  const response = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    // The profile in the URL picks the model; the name sent is not read.
    body: JSON.stringify({ model: 'hermes', stream: true, messages }),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(t('Hermes a répondu {status}.', { status: response.status }));
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      const content = (JSON.parse(line.slice(5)) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content;
      if (content) yield content;
    }
  }
}

// The text spoken as it comes: Pocket TTS says each sentence once it is complete. `onAudio` gets the voice's PCM
// (16 bits, mono) at its rate. Cut short (the trader talking over it, the bar closed), it gives what was sent to be said
// so far: a little more than was heard.
export async function speak(tts: WyomingAddress, voice: string, text: AsyncIterable<string>, onAudio: (pcm: Buffer, rate: number) => void, signal: AbortSignal): Promise<string> {
  const mouth = wyoming(tts, signal);
  let said = '';
  let failure: unknown = null;
  try {
    mouth.send('synthesize-start', { voice: { name: voice } });
    // Hermes failing midway still closes the stream: the voice says what came, then the failure is told.
    const fed = (async () => {
      try {
        for await (const piece of text) {
          said += piece;
          mouth.send('synthesize-chunk', { text: piece });
        }
      } catch (error) {
        failure = error;
      }
      mouth.send('synthesize-stop');
    })();
    let rate = 0;
    for (;;) {
      const event = await mouth.next();
      if (event.type === 'audio-start') rate = Number(event.data.rate);
      else if (event.type === 'audio-chunk' && event.payload) onAudio(event.payload, Number(event.data.rate ?? rate));
      else if (event.type === 'synthesize-stopped') break;
    }
    await fed;
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    mouth.close();
  }
  if (failure && !signal.aborted) throw failure;
  return said.trim();
}

// The chart the trader is looking at, for Hermes to talk about it without reading it through a tool: its stock, unit,
// indicators, the position held on it, and the bars in view (the latest of them, at most VIEW_BARS).
const VIEW_BARS = 120;
const DEFAULT_BARS = 60;
type ChartView = { symbol: string; period: Period; from: number | null; to: number | null; indicators: string[] };
const figure = (value: number) => Number(value.toPrecision(6));

export function chartContext(view: ChartView, bars: readonly Bar[], position: OpenPosition | null): string {
  const shown = bars.filter((bar) => (view.from === null || bar.time >= view.from) && (view.to === null || bar.time <= view.to));
  const rows = (shown.length > 0 ? shown : bars.slice(-DEFAULT_BARS)).slice(-VIEW_BARS);
  const last = rows.at(-1);
  // Written for Hermes alone, in English as his prompts are; the language he answers in is the desk's, always named.
  return [
    `Spoken conversation at the desk, in front of the chart: ${view.symbol} on ${view.period}${rows.length > 0 ? `, from ${DESK_CLOCK.format(rows[0]!.time)} to ${DESK_CLOCK.format(last!.time)} (${deskTimeZone} time)` : ''}.`,
    language() === 'en' ? 'The trader speaks English: answer in spoken English.' : 'The trader speaks French: answer in spoken French, with tu.',
    view.indicators.length > 0 ? `Indicators shown: ${view.indicators.join(', ')}.` : 'No indicator shown.',
    position && position.qty !== 0
      ? `Position held: ${position.qty} ${view.symbol} at an average price of ${figure(position.avgCost)}, now ${figure(position.marketPrice)} ${position.currency}.`
      : `No position on ${view.symbol}.`,
    `Bars shown, oldest first [time, open, high, low, close, volume]:`,
    ...rows.map((bar) => `${DESK_CLOCK.format(bar.time)} ${figure(bar.open)} ${figure(bar.high)} ${figure(bar.low)} ${figure(bar.close)} ${Math.round(bar.volume)}`),
  ].join('\n');
}

// A conversation lasts while the bar is open: its turns kept in memory, the oldest dropped past MAX_TURNS, the whole
// forgotten after IDLE_MS without a word. Nothing of it is written anywhere.
const MAX_TURNS = 12;
const IDLE_MS = 30 * 60_000;

export function createConversations(now: () => number) {
  const kept = new Map<string, { messages: ChatMessage[]; at: number }>();
  return {
    // What goes to Hermes: the chart as the system's word, then the conversation with the trader's new words.
    messages(id: string, context: string, said: string): ChatMessage[] {
      for (const [key, conversation] of kept) if (now() - conversation.at > IDLE_MS) kept.delete(key);
      const conversation = kept.get(id) ?? { messages: [], at: now() };
      const messages = [...conversation.messages, { role: 'user' as const, content: said }].slice(-MAX_TURNS * 2 + 1);
      // The conversation starts with the trader's words, as the model wants it.
      while (messages[0]?.role === 'assistant') messages.shift();
      conversation.messages = messages;
      conversation.at = now();
      kept.set(id, conversation);
      return [{ role: 'system', content: context }, ...conversation.messages];
    },
    // No answer (cut short, failed): the words go too, not to be answered twice.
    answered(id: string, answer: string) {
      const messages = kept.get(id)?.messages;
      if (!messages) return;
      if (answer) messages.push({ role: 'assistant', content: answer });
      else if (messages.at(-1)?.role === 'user') messages.pop();
    },
  };
}
