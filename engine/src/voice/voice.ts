import { language, t } from '../../../shared/i18n.ts';
import { deskTimeZone } from '../../../shared/time.ts';
import type { Screen } from '../mcp/analysis-tools.ts';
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

// Why Hermes gave up, in the desk's words: his provider out of credit, the one cause the trader settles himself; else his
// own words cut short, or his provider's alone when he quotes them (his advice before them is for a terminal).
const NO_CREDIT = /\b402\b|billing|insufficient (?:credit|balance|quota|funds)|credits? (?:balance|exhaust)/i;
export const gaveUp = (said: string) => (NO_CREDIT.test(said) ? t('plus de crédit chez ton fournisseur d’IA. Recharge-le, ou change de modèle dans Réglages › Hermes.') : said.split('Provider said:').at(-1)!.trim().slice(0, 300));

type Streamed = { choices?: { delta?: { content?: string }; finish_reason?: string | null }[]; error?: { message?: string } };
// Hermes' answer as it is written: the content of an OpenAI-format stream; his tool progress, sent as events of their
// own, carries no content and is skipped. A run that failed ends on `error`, its cause written just before as if he had
// answered it: each piece waits for the next one, so that this one is thrown and never shown nor said.
export async function* ask({ url, key }: HermesVoice, messages: readonly ChatMessage[], signal: AbortSignal): AsyncGenerator<string> {
  const response = await reached(fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    // The profile in the URL picks the model; the name sent is not read.
    body: JSON.stringify({ model: 'hermes', stream: true, messages }),
    signal,
  }));
  if (!response.ok || !response.body) throw new Error(t('Hermes a répondu {status}.', { status: response.status }));
  const decoder = new TextDecoder();
  let pending = '';
  let held = '';
  const body = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reached(body.read());
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
        const { choices, error } = JSON.parse(line.slice(5)) as Streamed;
        if (choices?.[0]?.finish_reason === 'error') throw new Error(gaveUp(NO_CREDIT.test(held) ? held : (error?.message ?? held)));
        const content = choices?.[0]?.delta?.content;
        if (!content) continue;
        if (held) yield held;
        held = content;
      }
    }
  } finally {
    // The trader talking over him stops the reading midway: Hermes is hung up on, his run ends there.
    void body.cancel().catch(() => undefined);
  }
  if (held) yield held;
}

// Hermes stopped, or stopping midway (his setup restarts him): said as such, not in the network's words.
const reached = <T>(call: Promise<T>): Promise<T> =>
  call.catch((failure: unknown) => {
    throw failure instanceof TypeError ? new Error(t('il est arrêté ou il redémarre. Réessaie dans quelques minutes.')) : failure;
  });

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

// The screen told to Hermes with each sentence, short, for him to talk about the chart without reading it through a
// tool: the stock, its unit, hours and range in view; each indicator shown with its settings and its last values in
// view; the drawings on screen; the position, working orders and price alerts on the stock; its latest headlines; and
// the bars in view (the latest VIEW_BARS of them, the screen read no further back). A part he cannot see is said so. The
// whole screen is get_screen's.
export const VIEW_BARS = 120;
const DEFAULT_BARS = 60;
const LAST_VALUES = 3;
const DRAWINGS_TOLD = 20;
const NEWS_TOLD = 5;
type Headline = { at: number; headline: string; category: string };
const told = (items: readonly Headline[]) => items.map((n) => `${DESK_CLOCK.format(n.at)} [${n.category}] ${n.headline}`).join(' | ');
// Items Alpaca gave that the headlines do not hold: a headline may be among the unreadable ones.
const leftOut = ({ leftOut: out }: { leftOut?: { noise: number; unreadable: number } }) => (out ? ` (${out.noise} left out as noise, ${out.unreadable} unreadable.)` : '');

export function screenContext(screen: Screen, how: 'spoken' | 'written' = 'spoken'): string {
  const { usMarket, symbol, period, session, visible, bars, indicators, drawings, position, alerts, news } = screen;
  const unseen = (what: string, part: { reason: string }) => `${what}: not available (${part.reason}). You do not see them: say so if it matters, never guess them.`;
  const rows = bars.available ? bars.rows : [];
  // The rows' times and the range's are written by the same clock: they compare as text.
  const inView = visible ? rows.flatMap((row, i) => (row[0]! >= visible.from && row[0]! <= visible.to ? [i] : [])) : [];
  const shown = inView.length > 0 ? inView.slice(-VIEW_BARS) : [...rows.keys()].slice(-DEFAULT_BARS);
  const last = shown.at(-1);
  const valuesAt = (line: readonly unknown[]) => (last === undefined ? [] : line.slice(Math.max(0, last + 1 - LAST_VALUES), last + 1));
  // Written for Hermes alone, in English as his prompts are; the language he answers in is the desk's, always named.
  return [
    `${how === 'spoken' ? 'Spoken' : 'Written'} conversation at the desk, in front of the chart: ${symbol} on ${period}, ${session === 'extended' ? 'extended hours (pre-market, after-hours and night included)' : 'regular hours'}${visible ? `, range in view from ${visible.from} to ${visible.to}` : ''} (${deskTimeZone} time).`,
    language() === 'en' ? `The trader ${how === 'spoken' ? 'speaks English: answer in spoken' : 'writes in English: answer in written'} English.` : `The trader ${how === 'spoken' ? 'speaks French: answer in spoken' : 'writes in French: answer in written'} French, with tu.`,
    `US market (${usMarket.market}): ${usMarket.open ? 'open' : 'closed'} now, ${usMarket.now} (${usMarket.timeZone}). Its next sessions: ${usMarket.sessions.join('; ')}. No other calendar: never a date or a closing of your own.`,
    !indicators.available
      ? unseen('Indicators', indicators)
      : indicators.items.length === 0
        ? 'No indicator shown.'
        : `Indicators shown, with the trader's settings, and their last ${LAST_VALUES} values ${inView.length > 0 ? 'in view' : 'on the latest bars'}, oldest first: ${indicators.items
            .map((item) => {
              if (item.error !== undefined) return `${item.name}: ${item.error}`;
              const named = `${item.name}${'params' in item && Array.isArray(item.params) ? `(${item.params.join(', ')})` : ''}`;
              const lines = Object.entries(item.lines).map(([label, line]) => `${label} ${valuesAt(line).join(', ')}`);
              return `${named}: ${lines.join('; ')}${'summary' in item && item.summary ? ` ${JSON.stringify(item.summary)}` : ''}`;
            })
            .join(' | ')}.`,
    !drawings.available
      ? unseen('Drawings', drawings)
      : drawings.items.length === 0
        ? `No drawing on screen${drawings.hidden > 0 ? ` (${drawings.hidden} hidden, which the trader does not see)` : ''}.`
        : [
            `Drawings on screen (${drawings.items.length}${drawings.hidden > 0 ? `, and ${drawings.hidden} hidden, which the trader does not see` : ''}):`,
            ...drawings.items.slice(0, DRAWINGS_TOLD).map((d) => `- ${d.tool} by ${d.author === 'hermes' ? 'you' : 'the trader'}${d.name ? ` « ${d.name} »` : ''}${d.text ? ` « ${d.text} »` : ''}: ${d.points.map((p) => `${p.price} at ${p.time}`).join(', ')}${d.set ? ` (set ${d.set})` : ''}`),
            ...(drawings.items.length > DRAWINGS_TOLD ? [`- and ${drawings.items.length - DRAWINGS_TOLD} more: get_screen.`] : []),
          ].join('\n'),
    !position.available
      ? unseen('Position and working orders', position)
      : [
          position.held ? `Position on ${symbol} (${position.account} account): ${JSON.stringify(position.held)}.` : `No position on ${symbol} (${position.account} account).`,
          position.orders.length > 0 ? `Working orders on ${symbol}: ${JSON.stringify(position.orders)}.` : `No working order on ${symbol}.`,
          ...('note' in position && position.note ? [position.note] : []),
        ].join(' '),
    !alerts.available ? unseen('Price alerts', alerts) : alerts.items.length > 0 ? `Price alerts on ${symbol}: ${JSON.stringify(alerts.items)}.` : `No price alert on ${symbol}.`,
    !news.available
      ? unseen('News', news)
      : `${news.items.length > 0 ? `News on ${symbol} from ${news.from} to ${news.to}, newest first: ${told(news.items.slice(0, NEWS_TOLD))}.` : `No headline on ${symbol} from ${news.from} to ${news.to}.`}${leftOut(news)}${!news.latest ? '' : !news.latest.available ? ` Latest headlines: not available (${news.latest.reason}).` : news.latest.items.length > 0 ? ` Latest since then: ${told(news.latest.items)}.${leftOut(news.latest)}` : ` No headline since then.${leftOut(news.latest)}`}`,
    !bars.available ? unseen('Bars', bars) : `Bars ${inView.length > 0 ? 'in view' : 'latest: the range in view is older than these, get_screen reads it'}, oldest first [time, open, high, low, close, volume]:`,
    ...shown.map((i) => rows[i]!.join(' ')),
    'The whole screen (every indicator value on the bars, each drawing in full, the news with their links) comes from get_screen: read it only when the question needs more than this.',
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
