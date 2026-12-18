import { useEffect, useRef } from 'react';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { Caduceus } from '../analyses/AnalysesPanel.tsx';
import type { useVoice, VoiceState } from './use-voice.ts';

const STATE_LABEL = translated<Record<Exclude<VoiceState, 'off'>, string>>({
  opening: msg('Hermes ouvre le micro…'),
  listening: msg('Hermes écoute'),
  thinking: msg('Hermes réfléchit…'),
  speaking: msg('Hermes parle'),
});
const BARS = 28;

// The spoken conversation, a lamp at the top of the chart: the sound heard or said as bars of gold, what Hermes is
// doing, the key that closes it. Nothing of the words is written.
export function VoiceBar({ voice }: { voice: ReturnType<typeof useVoice> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { state, error, analyser } = voice;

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
    <div role="status" aria-live="polite" className="hermes-voice pointer-events-auto absolute top-2 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full border px-4 py-1.5 text-xs">
      <span aria-hidden="true" className={state === 'thinking' ? 'motion-safe:animate-pulse' : ''}>
        <Caduceus size={16} />
      </span>
      {state !== 'off' && <canvas ref={canvas} width={168} height={22} aria-hidden="true" />}
      <span className="whitespace-nowrap">{error ?? (state === 'off' ? '' : STATE_LABEL[state])}</span>
      <kbd className="text-2xs opacity-70" title={t('Cmd+E ferme la conversation')}>
        ⌘E
      </kbd>
    </div>
  );
}
