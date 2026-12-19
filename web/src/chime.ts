// Two short tones, as a trading floor's squawk box: A5 then E6, a fifth apart, each a tenth of a second.
const TONE = { frequenciesHz: [880, 1320], ringGapS: 0.28, toneGapS: 0.09, attackS: 0.01, decayS: 0.12, lengthS: 0.13, peakGain: 0.18, silence: 0.0001 };
export function ring(audio: AudioContext, count: number) {
  for (let n = 0; n < count; n++) {
    TONE.frequenciesHz.forEach((frequency, i) => {
      const start = audio.currentTime + n * TONE.ringGapS + i * TONE.toneGapS;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(TONE.peakGain, start + TONE.attackS);
      gain.gain.exponentialRampToValueAtTime(TONE.silence, start + TONE.decayS);
      tone.connect(gain).connect(audio.destination);
      tone.start(start);
      tone.stop(start + TONE.lengthS);
    });
  }
}

// The alerts' sound, one for the page: browsers start sound only after a gesture on it, so it is made at the first click
// or key, and woken by each after. Before any, an alert shows without a sound.
let audio: AudioContext | null = null;
function wake() {
  if (typeof AudioContext === 'undefined') return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
}
if (typeof document !== 'undefined') {
  const options = { capture: true, passive: true };
  document.addEventListener('pointerdown', wake, options);
  document.addEventListener('keydown', wake, options);
}
export function chime(count: number): void {
  if (audio?.state === 'running') ring(audio, count);
}
