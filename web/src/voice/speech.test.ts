import { describe, expect, it } from 'vitest';
import { MAX_FRAMES, SPEECH_RATE, sentenceFinder, toSpeechRate, turnTaker, type VoiceEnd } from './speech.ts';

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
    expect(find.push(tone(ms(900), 0.001))).toBeNull(); // a breath to think
    const sentence = find.push(tone(ms(400), 0.001));
    expect(sentence).not.toBeNull();
    expect(sentence!.length).toBeGreaterThan(ms(600));
    expect(sentence!.length).toBeLessThan(ms(600 + 300 + 1300));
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
    expect(find.push(tone(ms(1300), 0.001), 10)).not.toBeNull();
  });

  it('is dropped when Hermes takes the word', () => {
    const find = sentenceFinder();
    find.push(tone(ms(600), 0.2));
    find.reset();
    expect(find.push(tone(ms(1300), 0.001))).toBeNull();
  });

  it('held, keeps every pause until it is sent, the moment before the key with it', () => {
    const find = sentenceFinder();
    find.push(tone(ms(500), 0.001));
    find.hold();
    expect(find.push(tone(ms(600), 0.2))).toBeNull();
    expect(find.push(tone(ms(3000), 0.001))).toBeNull();
    expect(find.push(tone(ms(600), 0.2))).toBeNull();
    const turn = find.send();
    expect(turn!.length).toBeGreaterThanOrEqual(ms(300 + 600 + 3000 + 600) - ms(20));
    expect(find.hearing()).toBe(false);
  });

  it('held with nothing said, sends nothing', () => {
    const find = sentenceFinder();
    find.hold();
    find.push(tone(ms(2000), 0.001));
    expect(find.send()).toBeNull();
  });
});

// Samples of a voice, or of the room, at 16 kHz.
const voice = (n: number) => tone(ms(n), 0.2);
const quiet = (n: number) => tone(ms(n), 0.001);

describe('turns by the key', () => {
  const taker = () => turnTaker(() => 'key');

  it('listen as soon as the voice opens, through every pause, until the key sends them', () => {
    const turns = taker();
    expect(turns.opened()).toEqual({ state: 'listening', speech: null, cut: false });
    for (const samples of [voice(800), quiet(3000), voice(800), quiet(5000)]) expect(turns.mic('listening', samples)).toEqual({ state: 'listening', speech: null, cut: false });
    const sent = turns.key('listening');
    expect(sent.state).toBe('thinking');
    expect(sent.speech!.length).toBeGreaterThanOrEqual(ms(9600) - ms(20));
  });

  it('wait after Hermes has answered, a voice opening nothing, until the key', () => {
    const turns = taker();
    expect(turns.mic('waiting', voice(2000))).toEqual({ state: 'waiting', speech: null, cut: false });
    expect(turns.mic('waiting', quiet(2000))).toEqual({ state: 'waiting', speech: null, cut: false });
    expect(turns.key('waiting')).toEqual({ state: 'listening', speech: null, cut: false });
    turns.mic('listening', voice(600));
    expect(turns.key('listening').speech).not.toBeNull();
  });

  it('go back to waiting when the key is pressed with nothing said', () => {
    const turns = taker();
    turns.opened();
    turns.mic('listening', quiet(1000));
    expect(turns.key('listening')).toEqual({ state: 'waiting', speech: null, cut: false });
  });

  it('never let a voice cut Hermes off, the key alone, which listens at once', () => {
    const turns = taker();
    expect(turns.mic('speaking', voice(3000))).toEqual({ state: 'speaking', speech: null, cut: false });
    expect(turns.mic('thinking', voice(3000))).toEqual({ state: 'thinking', speech: null, cut: false });
    expect(turns.key('speaking')).toEqual({ state: 'listening', speech: null, cut: true });
    expect(turns.key('thinking')).toEqual({ state: 'listening', speech: null, cut: true });
    turns.mic('listening', voice(600));
    // His own voice, heard before the key, is not in the trader's turn.
    expect(turns.key('listening').speech!.length).toBeLessThan(ms(700));
  });

  it('send a turn as it is when it reaches a minute', () => {
    const turns = taker();
    turns.opened();
    const block = voice(1000);
    const steps = Array.from({ length: 59 }, () => turns.mic('listening', block));
    expect(steps.every((step) => step.speech === null)).toBe(true);
    const capped = turns.mic('listening', block);
    expect(capped.state).toBe('thinking');
    expect(capped.speech!.length).toBe((MAX_FRAMES * SPEECH_RATE) / 50);
  });

  it('give up a minute held with nothing said, back to waiting', () => {
    const turns = taker();
    turns.opened();
    const block = quiet(1000);
    for (let i = 0; i < 59; i++) turns.mic('listening', block);
    expect(turns.mic('listening', block)).toEqual({ state: 'waiting', speech: null, cut: false });
  });
});

describe('turns at the silence', () => {
  const taker = () => turnTaker(() => 'silence');

  it('send each sentence at its pause, and the key sends the one being said at once', () => {
    const turns = taker();
    expect(turns.opened()).toEqual({ state: 'listening', speech: null, cut: false });
    turns.mic('listening', quiet(500));
    turns.mic('listening', voice(600));
    expect(turns.mic('listening', quiet(1300)).speech).not.toBeNull();
    turns.mic('listening', voice(600));
    expect(turns.key('listening').speech).not.toBeNull();
    expect(turns.key('listening')).toEqual({ state: 'listening', speech: null, cut: false });
  });

  it('let the trader’s voice cut Hermes off, as the key does', () => {
    const turns = taker();
    turns.mic('speaking', quiet(500));
    expect(turns.mic('speaking', voice(300))).toEqual({ state: 'listening', speech: null, cut: true });
    expect(taker().key('speaking')).toEqual({ state: 'listening', speech: null, cut: true });
  });

  it('follow the setting changed while the voice is open', () => {
    let end: VoiceEnd = 'silence';
    const turns = turnTaker(() => end);
    turns.opened();
    end = 'key';
    expect(turns.mic('speaking', voice(1000)).cut).toBe(false);
  });
});
