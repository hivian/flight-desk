import { useEffect, useRef } from 'react';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { Caduceus } from '../analyses/AnalysesPanel.tsx';
import { Cross } from '../ui.tsx';
import type { VoiceState } from './speech.ts';
import { VOICE_KEY, type useVoice } from './use-voice.ts';

const STATE_LABEL = translated<Record<Exclude<VoiceState, 'off'>, string>>({
  opening: msg('Hermes ouvre le micro…'),
  waiting: msg('Hermes attend'),
  listening: msg('Hermes écoute'),
  thinking: msg('Hermes réfléchit…'),
  speaking: msg('Hermes parle'),
});
// What the key, and its button, does now: send while Hermes listens, cut him off while he thinks or speaks, else talk.
const TALK_LABEL = translated<Record<Exclude<VoiceState, 'off' | 'opening'>, string>>({
  waiting: msg('Parler'),
  listening: msg('Envoyer'),
  thinking: msg('Couper'),
  speaking: msg('Couper'),
});
// The sound as a wave, the low notes of a voice in the middle and the higher ones out to both sides, over its band (some
// 100 Hz to 4 kHz). Drawn at twice its CSS size. Quiet, a few short bars in the middle; it opens out as someone speaks.
const METER = { bars: 15, width: 116, height: 36, bar: 4 };
const MIDDLE = (METER.bars - 1) / 2;
const RESTING = [14, 11, 7];
// A room's own hum, under a voice: no bar for it.
const HUM = 0.25;
const barHeightAt = (away: number, level: number) => {
  const swell = Math.cos((away / (MIDDLE + 1)) * (Math.PI / 2));
  const height = Math.max(0, (level - HUM) / (1 - HUM)) * METER.height * (0.4 + 0.6 * swell);
  return Math.max(RESTING[away] ?? 0, height < METER.bar ? 0 : height);
};
// A word and the key that stands for it, on one line of writing, the key quieter; no key on a phone.
const Keyed = ({ word }: { word: string }) => (
  <span className="flex items-baseline gap-1 leading-none">
    {word}
    <kbd className="font-sans text-[10px] leading-none font-normal opacity-70 pointer-coarse:hidden">{VOICE_KEY}</kbd>
  </span>
);

// The spoken conversation, a lamp at the foot of the screen beside Hermes' bubble, over the side column and clear of
// the chart (its tags, its price axis, its volume pane): his mark, or the sound in its place while someone speaks, and
// under it what he is doing; the key's next step on a button (talk, send, cut him off); a button that closes it, as
// Escape does. Its rim lights up while the microphone is open.
// Above it, the trader's last words as Hermes heard them, and a card for each thing he did on the desk: an order
// prepared waits in the ticket, lit until it is surely seen; a note kept opens the journal. Nothing of it is kept.
// On a phone it sits at the same place, under the thumb: over the chart's own rows or the ticket's send button
// (--dock).
export function VoiceBar({ voice, onOpen }: { voice: ReturnType<typeof useVoice>; onOpen?: (page: 'journal') => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { state, error, analyser, heard, cards } = voice;
  const sounding = state === 'listening' || state === 'speaking';

  useEffect(() => {
    const target = canvas.current;
    if (!sounding || !target) return;
    const draw = target.getContext('2d')!;
    const lamp = getComputedStyle(target).color;
    const levels = new Uint8Array(64);
    let frame = 0;
    const paint = () => {
      const source = analyser();
      if (source) source.getByteFrequencyData(levels);
      else levels.fill(0);
      const { width, height } = target;
      draw.clearRect(0, 0, width, height);
      draw.fillStyle = lamp;
      const step = (width - METER.bar) / (METER.bars - 1);
      for (let i = 0; i < METER.bars; i++) {
        const away = Math.abs(i - MIDDLE);
        const barHeight = barHeightAt(away, (levels[2 + away * 4] ?? 0) / 255);
        draw.beginPath();
        draw.roundRect(i * step, (height - barHeight) / 2, METER.bar, barHeight, METER.bar / 2);
        draw.fill();
      }
      frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [sounding, analyser]);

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
      <div className={`flex w-fit flex-col-reverse gap-1.5 ${error ? 'max-w-full' : 'shrink-0'}`}>
        <div
          role="status"
          aria-live="polite"
          data-session={voice.session() ?? undefined}
          data-live={state === 'listening' || undefined}
          className="hermes-voice pointer-events-auto flex min-h-12 max-w-full items-center gap-2 rounded-[24px] border py-1.5 pr-2 pl-3.5 text-xs max-desk:py-0.5 max-desk:text-sm"
        >
          {error && state !== 'off' && (
            <span aria-hidden="true" className="shrink-0">
              <Caduceus size={16} />
            </span>
          )}
          {error && <span className="min-w-0 flex-1">{error}</span>}
          {!error && state !== 'off' && (
            <span className="grid min-w-19 justify-items-center gap-[3px] text-2xs leading-none whitespace-nowrap max-desk:text-xs max-desk:leading-none">
              {sounding ? (
                <canvas ref={canvas} width={METER.width} height={METER.height} aria-hidden="true" className="h-[18px] w-[58px]" />
              ) : (
                <span aria-hidden="true" className={`grid h-[18px] place-items-center ${state === 'waiting' ? '' : 'motion-safe:animate-pulse'}`}>
                  <Caduceus size={16} />
                </span>
              )}
              {STATE_LABEL[state]}
            </span>
          )}
          {state !== 'opening' && state !== 'off' && (
            <button type="button" onClick={voice.talk} className="touch flex items-center font-bold whitespace-nowrap">
              {/* The pill, lower than the button a finger touches. */}
              <span data-cut={state === 'thinking' || state === 'speaking' || undefined} className="hermes-voice-step flex h-6 items-center rounded-full px-2.5 max-desk:h-8 max-desk:px-3.5">
                <Keyed word={TALK_LABEL[state]} />
              </span>
            </button>
          )}
          <button type="button" onClick={voice.close} aria-label={t('Fermer la conversation')} title={t('Échap ferme la conversation')} className="touch -ml-0.5 grid size-7 shrink-0 place-items-center rounded-full text-base leading-none opacity-70 hover:bg-current/15 hover:opacity-100">
            <Cross letter="×" />
          </button>
        </div>
        {heard && (
          // Never wider than the bar under it, whatever was said: its own width counts for nothing in theirs.
          <p aria-label={t('Ce que Hermes a entendu')} title={heard} className="hermes-voice-heard line-clamp-3 w-0 min-w-full rounded-[12px] px-3 py-1 text-2xs">
            {t('« {heard} »', { heard })}
          </p>
        )}
      </div>
      {cards.length > 0 && (
        <ul aria-label={t('Ce que Hermes a fait')} aria-live="polite" className="grid max-w-full justify-items-end gap-1">
          {cards.map((card) => (
            <li key={card.id} data-tone={card.tone} className="hermes-voice-card pointer-events-auto flex max-w-full items-center gap-2 rounded-control border px-3 py-1 text-2xs">
              <span aria-hidden="true">{card.tone === 'prepared' ? '◆' : '✓'}</span>
              <span className="min-w-0">{card.text}</span>
              {card.open && onOpen && (
                <button type="button" onClick={() => onOpen(card.open!)} className="font-bold underline underline-offset-2 hover:no-underline">
                  {t('Ouvrir le journal')}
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
      title={voice.error ?? t('{key} : parler à Hermes de vive voix', { key: VOICE_KEY })}
      aria-label={place === 'bar' ? t('Parler à Hermes') : undefined}
      className={`hermes-voice flex h-12 items-center gap-2 rounded-full border px-4 text-xs font-bold max-desk:text-base ${place === 'wide' ? 'w-full justify-center' : place === 'bar' ? 'shrink-0' : 'fixed right-20 bottom-4 z-40 max-desk:bottom-[calc(var(--foot)+16px)]'}`}
    >
      <Caduceus size={16} />
      <Keyed word={place === 'bar' ? t('Parler') : t('Parler à Hermes')} />
    </button>
  );
}
