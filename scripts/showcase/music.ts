import { writeFileSync } from 'node:fs';

// A small tune under the film, made here rather than taken from anyone: a lo-fi groove at 96 beats a minute on four
// chords (Cmaj7, Am7, Fmaj7, G6), a kick and a brushed snare, hi-hats on the eighths, a round bass on the roots, a
// plucked arpeggio on the chord tones (Karplus-Strong strings) and a faint pad behind. 16-bit stereo WAV, as ffmpeg
// reads it.
const RATE = 32_000;
const BPM = 96;
const BEAT_S = 60 / BPM;
const EIGHTH_S = BEAT_S / 2;
const BARS_PER_CHORD = 2;
// MIDI notes: the root an octave under the chord for the bass, the chord tones for the arpeggio and the pad.
const CHORDS = [
  { root: 36, tones: [60, 64, 67, 71] },
  { root: 33, tones: [57, 60, 64, 67] },
  { root: 29, tones: [53, 57, 60, 64] },
  { root: 31, tones: [55, 59, 62, 64] },
];
// Eighths of a bar: which carry the bass, the kick, the snare; the hats play them all, lighter off the beat.
const BASS_HITS = [1, 0, 0, 1, 0, 0, 1, 0];
const KICK_HITS = [1, 0, 0, 0, 1, 0, 0, 1];
const SNARE_HITS = [0, 0, 1, 0, 0, 0, 1, 0];
// The arpeggio climbs the chord and comes back, one tone an eighth, the top an octave up.
const ARPEGGIO = [0, 1, 2, 3, 4, 3, 2, 1];
const GAIN = { kick: 0.5, snare: 0.22, hat: 0.07, bass: 0.3, pluck: 0.26, pad: 0.05 };
const MASTER = 0.6;
const WIDEN_S = 0.009;

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32 - 0.5;
};

// A plucked string: a burst of noise through a short averaging delay line, ringing down.
const plucks = new Map<number, Float32Array>();
function pluck(midi: number): Float32Array {
  const kept = plucks.get(midi);
  if (kept) return kept;
  const period = Math.round(RATE / hz(midi));
  const length = Math.round(RATE * 1.1);
  const out = new Float32Array(length);
  const line = new Float32Array(period);
  const noise = seeded(midi);
  for (let i = 0; i < period; i++) line[i] = noise() * 2;
  for (let i = 0; i < length; i++) {
    const at = i % period;
    const next = (i + 1) % period;
    out[i] = line[at]!;
    line[at] = (line[at]! + line[next]!) * 0.5 * 0.996;
  }
  plucks.set(midi, out);
  return out;
}

export function writeMusic(file: string, seconds: number): void {
  const frames = Math.round(seconds * RATE);
  const mono = new Float32Array(frames);
  const add = (start: number, samples: ArrayLike<number>, gain: number) => {
    for (let i = 0; i < samples.length && start + i < frames; i++) if (start + i >= 0) mono[start + i]! += samples[i]! * gain;
  };
  const noise = seeded(7);
  const eighthFrames = Math.round(EIGHTH_S * RATE);

  // Drums and bass, bar by bar; the chord changes every two bars.
  const eighths = Math.ceil(frames / eighthFrames);
  for (let n = 0; n < eighths; n++) {
    const start = n * eighthFrames;
    const inBar = n % 8;
    const chord = CHORDS[Math.floor(n / (8 * BARS_PER_CHORD)) % CHORDS.length]!;
    if (KICK_HITS[inBar]) {
      const length = Math.round(RATE * 0.28);
      const kick = new Float32Array(length);
      for (let i = 0; i < length; i++) {
        const t = i / RATE;
        kick[i] = Math.sin(2 * Math.PI * (48 + 90 * Math.exp(-t * 28)) * t) * Math.exp(-t * 11);
      }
      add(start, kick, GAIN.kick);
    }
    if (SNARE_HITS[inBar]) {
      const length = Math.round(RATE * 0.16);
      const snare = new Float32Array(length);
      let low = 0;
      for (let i = 0; i < length; i++) {
        low = low * 0.6 + noise() * 0.4;
        snare[i] = (noise() * 0.7 + low * 1.2 + Math.sin(2 * Math.PI * 185 * (i / RATE)) * 0.4) * Math.exp(-(i / RATE) * 22);
      }
      add(start, snare, GAIN.snare);
    }
    {
      const length = Math.round(RATE * (inBar % 2 ? 0.04 : 0.06));
      const hat = new Float32Array(length);
      let high = 0;
      let previous = 0;
      for (let i = 0; i < length; i++) {
        const white = noise();
        high = white - previous;
        previous = white;
        hat[i] = high * Math.exp(-(i / RATE) * 60);
      }
      add(start, hat, GAIN.hat * (inBar % 2 ? 0.55 : 1));
    }
    if (BASS_HITS[inBar]) {
      const length = Math.round(EIGHTH_S * 1.6 * RATE);
      const bass = new Float32Array(length);
      const f = hz(chord.root);
      for (let i = 0; i < length; i++) {
        const t = i / RATE;
        const env = Math.min(1, t * 200) * Math.exp(-t * 3.5);
        bass[i] = (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * 2 * f * t)) * env;
      }
      add(start, bass, GAIN.bass);
    }
    // The arpeggio, a tone an eighth; the top tone an octave up.
    const step = ARPEGGIO[inBar]!;
    const tone = step < chord.tones.length ? chord.tones[step]! : chord.tones[0]! + 12;
    add(start, pluck(tone), GAIN.pluck);
  }

  // The pad: the chord tones as soft sines, swelling in over each change.
  const chordFrames = 8 * BARS_PER_CHORD * eighthFrames;
  for (let start = 0, c = 0; start < frames; start += chordFrames, c++) {
    const chord = CHORDS[c % CHORDS.length]!;
    for (let i = 0; i < chordFrames && start + i < frames; i++) {
      const t = i / RATE;
      const env = Math.min(1, t / 1.2) * Math.min(1, (chordFrames - i) / (RATE * 0.8));
      let sample = 0;
      for (const tone of chord.tones) sample += Math.sin(2 * Math.PI * hz(tone - 12) * t) / chord.tones.length;
      mono[start + i]! += sample * env * GAIN.pad;
    }
  }

  // Master: soft clipping, a short delay to the right for width, a fade at both ends.
  const delay = Math.round(WIDEN_S * RATE);
  const pcm = Buffer.alloc(frames * 4);
  const clip = (x: number) => Math.tanh(x * MASTER);
  for (let i = 0; i < frames; i++) {
    const fade = Math.min(1, i / (1.5 * RATE), (frames - i) / (3 * RATE));
    const left = clip(mono[i]!) * fade;
    const right = clip(i >= delay ? mono[i - delay]! : 0) * fade;
    pcm.writeInt16LE(Math.round(left * 32767), i * 4);
    pcm.writeInt16LE(Math.round(right * 32767), i * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  writeFileSync(file, Buffer.concat([header, pcm]));
}
