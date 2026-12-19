import { describe, expect, it } from 'vitest';
import { SPEECH_RATE, sentenceFinder, toSpeechRate } from './speech.ts';

const ms = (n: number) => (SPEECH_RATE * n) / 1000;
const tone = (length: number, amplitude: number) => Int16Array.from({ length }, (_, i) => Math.round(Math.sin(i / 3) * amplitude * 32_767));

describe('the speech rate', () => {
  it('brings 48 kHz down to 16 kHz, a mean of three samples each', () => {
    const out = toSpeechRate(Float32Array.from([0.3, 0.3, 0.3, -0.6, -0.6, -0.6]), 48_000);
    expect([...out]).toEqual([Math.round(0.3 * 32_767), Math.round(-0.6 * 32_767)]);
  });

  it('keeps the length at 44.1 kHz, a rate that does not divide', () => {
    expect(toSpeechRate(new Float32Array(44_100), 44_100)).toHaveLength(16_000);
  });
});

describe('a sentence', () => {
  it('comes out once its pause has come, with the voice and the moment before it', () => {
    const find = sentenceFinder();
    expect(find.push(tone(ms(500), 0.001))).toBeNull();
    expect(find.push(tone(ms(600), 0.2))).toBeNull();
    const sentence = find.push(tone(ms(900), 0.001));
    expect(sentence).not.toBeNull();
    expect(sentence!.length).toBeGreaterThan(ms(600));
    expect(sentence!.length).toBeLessThan(ms(600 + 300 + 900));
  });

  it('leaves out a click too short to be words, and the room hum', () => {
    const find = sentenceFinder();
    expect(find.push(tone(ms(2000), 0.005))).toBeNull();
    expect(find.push(tone(ms(100), 0.3))).toBeNull();
    expect(find.push(tone(ms(1000), 0.001))).toBeNull();
  });

  it('cuts Hermes off only once the voice has lasted the longer start asked for', () => {
    const find = sentenceFinder();
    find.push(tone(ms(500), 0.001));
    find.push(tone(ms(100), 0.2), 10);
    expect(find.hearing()).toBe(false);
    find.push(tone(ms(200), 0.2), 10);
    expect(find.hearing()).toBe(true);
    expect(find.push(tone(ms(900), 0.001), 10)).not.toBeNull();
  });

  it('is dropped when Hermes takes the word', () => {
    const find = sentenceFinder();
    find.push(tone(ms(600), 0.2));
    find.reset();
    expect(find.push(tone(ms(900), 0.001))).toBeNull();
  });
});
