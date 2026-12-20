import type { HermesPrefs } from '../../../shared/schemas.ts';

// The trader's speech as the engine wants it: 16 kHz, 16-bit samples, cut into turns by the trader's key, or by the
// pauses between sentences.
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
// taken, as a share of full scale), END_SILENCE_FRAMES (the pause that ends a sentence when the silence ends it). A
// noisy room may want a trained detector (Silero) one day.
const FRAME = SPEECH_RATE / 50; // 20 ms
const LEVEL_RATIO = 3;
const MIN_LEVEL = 0.012;
const START_FRAMES = 3; // 60 ms of voice open a sentence
// 200 ms of voice over Hermes' own cut him off: what is left of his voice after the browser's echo cancellation
// becomes the room's noise, but a burst of it should not stop him. Shorter if he is hard to cut off.
const BARGE_IN_FRAMES = 10;
const MIN_VOICED_FRAMES = 10; // a sentence holds at least 200 ms of voice, a cough or a click less
const END_SILENCE_FRAMES = 60; // 1.2 s of quiet end it, a breath to think left in
const PRE_ROLL_FRAMES = 15; // the 300 ms before its start, not to clip the first syllable
export const MAX_FRAMES = 60 * 50; // 60 s at most, as the engine takes: sent as it is when it comes
const NOISE_EASE = 0.05;

const levelOf = (frame: Int16Array) => {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / frame.length) / 32_768;
};

// Samples in as they come, a sentence out when its pause comes; or, held, a turn out when the trader sends it.
export function sentenceFinder() {
  let pending = new Int16Array(0);
  let noise = MIN_LEVEL / LEVEL_RATIO;
  let before: Int16Array[] = [];
  let sentence: Int16Array[] | null = null;
  let voiced = 0;
  let quiet = 0;
  let opening = 0;
  let held = false;

  const close = (): Int16Array<ArrayBuffer> | null => {
    const kept = sentence && voiced >= MIN_VOICED_FRAMES ? sentence : null;
    sentence = null;
    held = false;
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
        if ((!held && quiet >= END_SILENCE_FRAMES) || sentence.length >= MAX_FRAMES) found = close() ?? found;
      }
      pending = all.slice(at);
      return found;
    },
    // A sentence has begun and is being heard.
    hearing: () => sentence !== null,
    // The trader's turn, from now: no voice awaited to open it, no pause ends it; send() does, or the cap.
    hold() {
      sentence ??= before;
      held = true;
    },
    // The turn, or the sentence being heard, ended now: out if it holds words.
    send: () => close(),
    // Whatever was being heard is dropped: the trader's words while Hermes thinks are not a question.
    reset() {
      pending = new Int16Array(0);
      close();
    },
  };
}

export type VoiceState = 'off' | 'opening' | 'waiting' | 'listening' | 'thinking' | 'speaking';
// How the trader's turn ends: by the key (Cmd+E again; his pauses never end it, nor his voice cut Hermes off), or at
// the pause after a sentence (his voice over Hermes cuts him off).
export type VoiceEnd = HermesPrefs['voiceEnd'];
// A step of the conversation: the state that follows, the speech to send, and whether Hermes is cut off.
type Step = { state: VoiceState; speech: Int16Array<ArrayBuffer> | null; cut: boolean };

// Whose turn it is, from the trader's key and his microphone. `end` is read at each step: the setting may change while
// the voice is open.
export function turnTaker(end: () => VoiceEnd) {
  const finder = sentenceFinder();
  const stay = (state: VoiceState): Step => ({ state, speech: null, cut: false });
  const listen = (cut: boolean): Step => {
    if (end() === 'key') finder.hold();
    return { state: 'listening', speech: null, cut };
  };
  return {
    // The microphone open: listening at once.
    opened: () => listen(false),
    // Cmd+E, or the bar's button, the voice open: what was said sent, or Hermes cut off to listen.
    key(state: VoiceState): Step {
      if (state === 'off' || state === 'opening') return stay(state);
      if (state !== 'listening') return listen(state !== 'waiting');
      const speech = finder.send();
      return speech ? { state: 'thinking', speech, cut: false } : stay(end() === 'key' ? 'waiting' : 'listening');
    },
    // A block of the microphone's samples, at 16 kHz.
    mic(state: VoiceState, samples: Int16Array): Step {
      const key = end() === 'key';
      // While Hermes thinks, or speaks to a trader who sends by the key, the microphone is not heard.
      if (state !== 'waiting' && state !== 'listening' && (state !== 'speaking' || key)) {
        finder.reset();
        return stay(state);
      }
      // Waiting for the key, no voice opens a turn: the moment before it is kept, for a first word said with the key.
      const speech = finder.push(samples, state === 'waiting' ? Infinity : state === 'speaking' ? BARGE_IN_FRAMES : undefined);
      if (speech) return { state: 'thinking', speech, cut: state === 'speaking' };
      // The trader talking over Hermes: he stops, and the rest of the sentence is listened to as a question.
      if (state === 'speaking' && finder.hearing()) return { state: 'listening', speech: null, cut: true };
      // A turn held as long as one may last with nothing said in it: back to waiting.
      if (key && state === 'listening' && !finder.hearing()) return stay('waiting');
      return stay(state);
    },
  };
}
