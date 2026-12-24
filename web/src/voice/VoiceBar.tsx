import { useEffect, useRef } from 'react';
import { t } from '../../../shared/text.ts';
import { Caduceus } from '../analyses/AnalysesPanel.tsx';
import { Cross } from '../ui.tsx';
import type { VoiceState } from './speech.ts';
import { VOICE_KEY, type useVoice } from './use-voice.ts';

const STATE_LABEL: Record<Exclude<VoiceState, 'off'>, string> = {
  opening: 'Hermes is opening the microphone…',
  waiting: 'Hermes is waiting',
  listening: 'Hermes is listening',
  thinking: 'Hermes is thinking…',
  speaking: 'Hermes is speaking',
};
// What the key, and its button, does now: send while Hermes listens, cut him off while he thinks or speaks, else talk.
const TALK_LABEL: Record<Exclude<VoiceState, 'off' | 'opening'>, string> = {
  waiting: 'Talk',
  listening: 'Send',
  thinking: 'Interrupt',
  speaking: 'Interrupt',
};
// A line under the words, as wide as them, drawn at twice its CSS size. Flat while nobody speaks; the sound lifts it into
// bars, the low notes of a voice in the middle and the higher ones out to both sides, over its band (some 100 Hz to
// 4 kHz); a light slides along it while Hermes thinks.
const METER = { width: 196, height: 28, line: 4, bars: 25, slide: 60, slideMs: 1_100 };
const MIDDLE = (METER.bars - 1) / 2;
// A room's own hum, under a voice: no bar for it.
const HUM = 0.25;
function drawMeter(draw: CanvasRenderingContext2D, levels: Uint8Array | null, slide: number | null) {
  const { width, height, line, bars } = METER;
  const bar = (x: number, w: number, h: number) => {
    draw.beginPath();
    draw.roundRect(x, (height - h) / 2, w, h, line / 2);
    draw.fill();
  };
  draw.clearRect(0, 0, width, height);
  draw.globalAlpha = 0.3;
  bar(0, width, line);
  draw.globalAlpha = 1;
  if (slide !== null) bar(slide * (width - METER.slide), METER.slide, line);
  if (!levels) return;
  for (let i = 0; i < bars; i++) {
    const away = Math.abs(i - MIDDLE);
    const level = Math.max(0, ((levels[2 + Math.floor(away * 2.4)] ?? 0) / 255 - HUM) / (1 - HUM));
    const tall = level * height * (0.4 + 0.6 * Math.cos((away / (MIDDLE + 1)) * (Math.PI / 2)));
    if (tall > line) bar(i * ((width - line) / (bars - 1)), line, tall);
  }
}
// A word and the key that stands for it, on one line of writing, the key quieter; no key on a phone.
const Keyed = ({ word }: { word: string }) => (
  <span className="flex items-baseline gap-1 leading-none">
    {word}
    <kbd className="font-sans text-[10px] leading-none font-normal opacity-70 pointer-coarse:hidden">{VOICE_KEY}</kbd>
  </span>
);

// The spoken conversation, a lamp at the foot of the screen beside Hermes' bubble, over the side column and clear of
// the chart (its tags, its price axis, its volume pane): what Hermes is doing, the sound on a line under it; the key's next step on a button (talk, send, cut him off); a button that closes it, as
// Escape does. Its rim lights up while the microphone is open.
// Above it, the trader's last words as Hermes heard them, and a card for each thing he did on the desk: an order
// prepared waits in the ticket, lit until it is surely seen; a note kept opens the journal. Nothing of it is kept.
// On a phone it sits at the same place, under the thumb: over the chart's own rows or the ticket's send button
// (--dock).
// `waiting`: what he drew while he talked, kept off the chart until the trader shows it (Settings).
export function VoiceBar({ voice, onOpen, waiting = 0, onShow }: { voice: ReturnType<typeof useVoice>; onOpen?: (page: 'journal') => void; waiting?: number; onShow?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { state, error, analyser, heard, cards } = voice;

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const draw = target.getContext('2d')!;
    draw.fillStyle = getComputedStyle(target).color;
    const levels = new Uint8Array(64);
    const sounding = state === 'listening' || state === 'speaking';
    const sliding = state === 'thinking' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    const paint = () => {
      const source = sounding ? analyser() : null;
      source?.getByteFrequencyData(levels);
      // There and back, slower at the ends; in the middle for who wants no motion.
      const slide = state !== 'thinking' ? null : sliding ? (1 - Math.cos((performance.now() / METER.slideMs) * Math.PI)) / 2 : 0.5;
      drawMeter(draw, source ? levels : null, slide);
      if (sounding || sliding) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [state, analyser]);

  if (state === 'off' && !error) return null;
  // Open, in the place of the button that opened it, left of the bubble, over the side column; closed on a failure,
  // over that button and the bubble.
  const place =
    state === 'off'
      ? 'right-4 bottom-20 w-[calc(var(--aside)-32px)] max-desk:bottom-[calc(var(--foot)+var(--dock)+72px)] max-desk:w-[calc(100vw-32px)]'
      : 'right-20 bottom-4 w-[calc(var(--aside)-96px)] max-desk:right-4 max-desk:z-50 max-desk:bottom-[calc(var(--foot)+var(--dock)+16px)] max-desk:w-[calc(100vw-32px)]';
  return (
    <div className={`pointer-events-none visible fixed z-30 flex flex-col-reverse items-end gap-1.5 ${place}`}>
      {/* As wide as what it says: past a narrow column, over the chart's edge rather than cut. */}
      <div className={`flex w-fit flex-col-reverse gap-1.5 ${state === 'off' ? 'max-w-full' : 'shrink-0'}`}>
        <div
          role="status"
          aria-live="polite"
          data-session={voice.session() ?? undefined}
          data-live={state === 'listening' || undefined}
          className="hermes-voice pointer-events-auto flex min-h-12 max-w-full items-center gap-2.5 rounded-[24px] border py-1.5 pr-2.5 pl-4 text-xs max-desk:py-0.5 max-desk:text-sm"
        >
          {state === 'off' ? (
            <span className="min-w-0 flex-1">{error}</span>
          ) : (
            <span className="grid gap-[3px]">
              {/* Small on the desk: the sound under it tells it already. */}
              <span className="hermes-voice-state text-[10px] leading-3 whitespace-nowrap max-desk:text-2xs max-desk:leading-[14px]">{STATE_LABEL[state]}</span>
              <canvas ref={canvas} width={METER.width} height={METER.height} aria-hidden="true" className="h-[14px] w-[98px]" />
            </span>
          )}
          {state !== 'opening' && state !== 'off' && (
            <button type="button" onClick={voice.talk} className="touch flex items-center font-bold whitespace-nowrap">
              {/* The pill, lower than the button a finger touches. */}
              <span data-cut={state === 'thinking' || state === 'speaking' || undefined} className="hermes-voice-step flex h-6 min-w-[86px] items-center justify-center rounded-full px-2.5 max-desk:h-8 max-desk:px-3.5">
                <Keyed word={TALK_LABEL[state]} />
              </span>
            </button>
          )}
          <button type="button" onClick={voice.close} aria-label="Close the conversation" title="Escape closes the conversation" className="touch -ml-1.5 grid size-6 shrink-0 max-desk:size-7 place-items-center rounded-full text-base leading-none opacity-70 hover:bg-current/15 hover:opacity-100">
            <Cross letter="×" />
          </button>
        </div>
        {error && state !== 'off' && (
          // Over the bar, never in it: he goes on seeing whether he is listened to.
          <p role="alert" title={error} className="hermes-voice-heard line-clamp-3 w-0 min-w-full rounded-[12px] px-3 py-1 text-2xs text-critical-ink not-italic">
            {error}
          </p>
        )}
        {heard && (
          // Never wider than the bar under it, whatever was said: its own width counts for nothing in theirs.
          <p aria-label="What Hermes heard" title={heard} className="hermes-voice-heard line-clamp-3 w-0 min-w-full rounded-[12px] px-3 py-1 text-2xs">
            {t('“{heard}”', { heard })}
          </p>
        )}
      </div>
      {(cards.length > 0 || (waiting > 0 && state !== 'off')) && (
        <ul aria-label="What Hermes did" aria-live="polite" className="grid max-w-full justify-items-end gap-1">
          {waiting > 0 && state !== 'off' && (
            <li data-tone="prepared" className="hermes-voice-card pointer-events-auto flex max-w-full items-center gap-2 rounded-control border px-3 py-1 text-2xs">
              <span aria-hidden="true">◆</span>
              <span>{t('{count} drawings', { count: waiting })}</span>
              <button type="button" onClick={onShow} className="touch font-bold whitespace-nowrap underline underline-offset-2 hover:no-underline">
                Show on the chart
              </button>
            </li>
          )}
          {cards.map((card) => (
            <li key={card.id} data-tone={card.tone} className="hermes-voice-card pointer-events-auto flex max-w-full items-center gap-2 rounded-control border px-3 py-1 text-2xs">
              <span aria-hidden="true">{card.tone === 'prepared' ? '◆' : '✓'}</span>
              <span className="min-w-0">{card.text}</span>
              {card.open && onOpen && (
                <button type="button" onClick={() => onOpen(card.open!)} className="font-bold underline underline-offset-2 hover:no-underline">
                  Open the journal
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// What opens the voice without a keyboard, for the mouse and the thumb: a lamp beside Hermes' bubble at the foot of the
// screen, doing what Cmd+E does. Gone while the voice is open, the bar's buttons taking over; a microphone the browser
// would not give is told in the bar, and in its tooltip.
// In the flow of a phone's screen instead: `wide`, over its width; `bar`, beside the orders' buttons, in a word.
export function VoiceButton({ voice, place }: { voice: Pick<ReturnType<typeof useVoice>, 'state' | 'error' | 'talk'>; place?: 'wide' | 'bar' }) {
  if (voice.state !== 'off') return null;
  return (
    <button
      type="button"
      onClick={voice.talk}
      title={voice.error ?? t('{key}: talk to Hermes aloud', { key: VOICE_KEY })}
      aria-label={place === 'bar' ? 'Talk to Hermes' : undefined}
      className={`hermes-voice flex h-12 items-center gap-2 rounded-full border px-4 text-xs font-bold max-desk:text-base ${place === 'wide' ? 'w-full justify-center' : place === 'bar' ? 'shrink-0' : 'fixed right-20 bottom-4 z-40 max-desk:bottom-[calc(var(--foot)+16px)]'}`}
    >
      <Caduceus size={16} />
      <Keyed word={place === 'bar' ? 'Talk' : 'Talk to Hermes'} />
    </button>
  );
}
