// The trader's speech as the engine wants it: 16 kHz, 16-bit samples, cut into sentences by the pauses between them.
export const SPEECH_RATE = 16_000;

// The microphone's samples (floats at the sound card's rate) brought down to 16 kHz: each sample out is the mean of
// the ones it covers, which keeps the high pitches from folding back into the voice.
export function toSpeechRate(input: Float32Array, rate: number): Int16Array {
  const step = rate / SPEECH_RATE;
  const out = new Int16Array(Math.floor(input.length / step));
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j]!;
    out[i] = Math.max(-32_768, Math.min(32_767, Math.round((sum / (to - from)) * 32_767)));
  }
  return out;
}

// ponytail: an energy gate against the room's own noise, not a speech model. Its knobs, for a microphone that hears
// too much or too little: LEVEL_RATIO (how far over the room's noise a voice must be), MIN_LEVEL (the quietest voice
// taken, as a share of full scale), END_SILENCE_FRAMES (the pause that ends a sentence). A noisy room may want a
// trained detector (Silero) one day.
const FRAME = SPEECH_RATE / 50; // 20 ms
const LEVEL_RATIO = 3;
const MIN_LEVEL = 0.012;
const START_FRAMES = 3; // 60 ms of voice open a sentence
// 200 ms of voice over Hermes' own cut him off: what is left of his voice after the browser's echo cancellation
// becomes the room's noise, but a burst of it should not stop him. Shorter if he is hard to cut off.
export const BARGE_IN_FRAMES = 10;
const MIN_VOICED_FRAMES = 10; // a sentence holds at least 200 ms of voice, a cough or a click less
const END_SILENCE_FRAMES = 40; // 800 ms of quiet end it
const PRE_ROLL_FRAMES = 15; // the 300 ms before its start, not to clip the first syllable
const MAX_FRAMES = 20 * 50; // 20 s at most, as the engine takes
const NOISE_EASE = 0.05;

const levelOf = (frame: Int16Array) => {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / frame.length) / 32_768;
};

// Samples in as they come, a sentence out when its pause comes.
export function sentenceFinder() {
  let pending = new Int16Array(0);
  let noise = MIN_LEVEL / LEVEL_RATIO;
  let before: Int16Array[] = [];
  let sentence: Int16Array[] | null = null;
  let voiced = 0;
  let quiet = 0;
  let opening = 0;

  const close = (): Int16Array<ArrayBuffer> | null => {
    const kept = sentence && voiced >= MIN_VOICED_FRAMES ? sentence : null;
    sentence = null;
    before = [];
    voiced = quiet = opening = 0;
    if (!kept) return null;
    const out = new Int16Array(kept.reduce((n, frame) => n + frame.length, 0));
    let at = 0;
    for (const frame of kept) {
      out.set(frame, at);
      at += frame.length;
    }
    return out;
  };

  return {
    // startFrames: how long a voice must last to open a sentence.
    push(samples: Int16Array, startFrames = START_FRAMES): Int16Array<ArrayBuffer> | null {
      const all = new Int16Array(pending.length + samples.length);
      all.set(pending);
      all.set(samples, pending.length);
      let at = 0;
      let found: Int16Array<ArrayBuffer> | null = null;
      for (; at + FRAME <= all.length; at += FRAME) {
        const frame = all.slice(at, at + FRAME);
        const level = levelOf(frame);
        const loud = level > Math.max(MIN_LEVEL, noise * LEVEL_RATIO);
        if (!sentence) {
          if (!loud) noise += (level - noise) * NOISE_EASE;
          opening = loud ? opening + 1 : 0;
          before = [...before, frame].slice(-PRE_ROLL_FRAMES);
          if (opening >= startFrames) {
            sentence = before;
            voiced = opening;
          }
          continue;
        }
        sentence.push(frame);
        if (loud) {
          voiced++;
          quiet = 0;
        } else quiet++;
        if (quiet >= END_SILENCE_FRAMES || sentence.length >= MAX_FRAMES) found = close() ?? found;
      }
      pending = all.slice(at);
      return found;
    },
    // A sentence has begun and is being heard.
    hearing: () => sentence !== null,
    // Whatever was being heard is dropped: the trader's words while Hermes thinks are not a question.
    reset() {
      pending = new Int16Array(0);
      close();
    },
  };
}
