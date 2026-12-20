import { useEffect, useRef } from 'react';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { Caduceus } from '../analyses/AnalysesPanel.tsx';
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
const BARS = 28;

// The spoken conversation, a lamp at the top right of the page, clear of the ticket and of the price axis: the sound heard or said as bars of gold, what Hermes is
// doing, the key's next step on a button (talk, send, cut him off) and a button that closes it, as Escape does. Under
// it, the trader's last words as Hermes heard them, and a card for each thing he did on the desk: an order prepared
// waits in the ticket, lit until it is surely seen; a note kept opens the journal. Nothing of it is kept.
// On a narrow screen (a phone) it sits at the foot instead, over Hermes' bubble, under the thumb and still in view once
// the page has scrolled to the column; its words and cards above it.
export function VoiceBar({ voice, onOpen }: { voice: ReturnType<typeof useVoice>; onOpen?: (page: 'journal') => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { state, error, analyser, heard, cards } = voice;

  useEffect(() => {
    const target = canvas.current;
    if (state === 'off' || !target) return;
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
      const gap = 2;
      const barWidth = (width - gap * (BARS - 1)) / BARS;
      for (let i = 0; i < BARS; i++) {
        // The voice's band (some 100 Hz to 4 kHz) spread over the bars, a breath of height when quiet.
        const level = state === 'thinking' ? 0.15 + 0.1 * Math.sin(Date.now() / 180 + i / 2) : (levels[2 + i] ?? 0) / 255;
        const barHeight = Math.max(2, level * height);
        draw.fillRect(i * (barWidth + gap), (height - barHeight) / 2, barWidth, barHeight);
      }
      frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [state, analyser]);

  if (state === 'off' && !error) return null;
  return (
    <div className="pointer-events-none absolute top-2 right-16 z-30 flex w-[min(520px,calc(100%-88px))] flex-col items-end gap-1.5 max-desk:fixed max-desk:top-auto max-desk:right-4 max-desk:bottom-36 max-desk:w-[calc(100vw-32px)] max-desk:flex-col-reverse">
      <div role="status" aria-live="polite" data-session={voice.session() ?? undefined} className="hermes-voice pointer-events-auto flex max-w-full items-center gap-3 rounded-full border px-4 py-1.5 text-xs">
        <span aria-hidden="true" className={state === 'thinking' ? 'motion-safe:animate-pulse' : ''}>
          <Caduceus size={16} />
        </span>
        {state !== 'off' && <canvas ref={canvas} width={168} height={22} aria-hidden="true" className="min-w-0 shrink" />}
        <span className={`whitespace-nowrap ${error ? 'min-w-0 max-desk:whitespace-normal' : 'shrink-0'}`}>{error ?? (state === 'off' ? '' : STATE_LABEL[state])}</span>
        {state !== 'opening' && state !== 'off' && (
          <button type="button" onClick={voice.talk} className="flex items-center gap-1.5 rounded-full border border-current/40 px-2 py-0.5 font-bold whitespace-nowrap hover:bg-current/10">
            {TALK_LABEL[state]}
            <kbd className="text-2xs font-normal opacity-70 pointer-coarse:hidden">{VOICE_KEY}</kbd>
          </button>
        )}
        <button type="button" onClick={voice.close} aria-label={t('Fermer la conversation')} title={t('Échap ferme la conversation')} className="-mr-1 px-1 text-sm leading-none opacity-70 hover:opacity-100">
          ×
        </button>
      </div>
      {heard && (
        <p aria-label={t('Ce que Hermes a entendu')} className="hermes-voice-heard max-w-full truncate rounded-full px-3 py-0.5 text-2xs">
          {t('« {heard} »', { heard })}
        </p>
      )}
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
export function VoiceButton({ voice }: { voice: Pick<ReturnType<typeof useVoice>, 'state' | 'error' | 'talk'> }) {
  if (voice.state !== 'off') return null;
  return (
    <button
      type="button"
      onClick={voice.talk}
      title={voice.error ?? t('{key} : parler à Hermes de vive voix', { key: VOICE_KEY })}
      className="hermes-voice fixed right-20 bottom-4 z-40 flex h-12 items-center gap-2 rounded-full border px-4 text-xs font-bold max-desk:bottom-20"
    >
      <Caduceus size={16} />
      {t('Parler à Hermes')}
      <kbd className="text-2xs font-normal opacity-70 pointer-coarse:hidden">{VOICE_KEY}</kbd>
    </button>
  );
}
