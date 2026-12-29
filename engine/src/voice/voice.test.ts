import { describe, expect, it } from 'vitest';
import { createConversations, speechPieces } from './voice.ts';
import { encodeEvent, eventReader } from './wyoming.ts';

describe('Wyoming events', () => {
  it('come out whole however the bytes are cut, data and payload included', () => {
    const bytes = Buffer.concat([encodeEvent('audio-start', { rate: 24_000, width: 2, channels: 1 }), encodeEvent('audio-chunk', { rate: 24_000 }, Buffer.from([1, 2, 3, 4])), encodeEvent('synthesize-stopped')]);
    const read = eventReader();
    const events = [...bytes].flatMap((byte) => read(Buffer.from([byte])));
    expect(events.map((e) => e.type)).toEqual(['audio-start', 'audio-chunk', 'synthesize-stopped']);
    expect(events[0]!.data).toEqual({ rate: 24_000, width: 2, channels: 1 });
    expect([...events[1]!.payload!]).toEqual([1, 2, 3, 4]);
    expect(events[2]!.payload).toBeNull();
  });

  it('take their data inline too, as older servers write it', () => {
    expect(eventReader()(Buffer.from('{"type":"transcript","data":{"text":"hello"}}\n'))[0]!.data).toEqual({ text: 'hello' });
  });
});

const DAY = 86_400_000;

describe('a conversation', () => {
  it('gives Hermes the chart first, then the words in order; unanswered words are not asked twice', () => {
    let now = 0;
    const talks = createConversations(() => now);
    talks.messages('s', 'chart', 'hello');
    talks.answered('s', 'hi');
    talks.messages('s', 'chart', 'are you there?');
    talks.answered('s', '');
    const messages = talks.messages('s', 'chart 2', 'and the RSI?');
    expect(messages).toEqual([
      { role: 'system', content: 'chart 2' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'and the RSI?' },
    ]);
    now += 31 * 60_000 + DAY;
    expect(talks.messages('s', 'g', 'again')).toHaveLength(2);
  });
});

describe('a long turn heard', () => {
  // Sentences of 4 s with a pause of half a second after each, as PCM at 16 kHz.
  const second = 16_000 * 2;
  const turn = (sentences: number) =>
    Buffer.concat(
      Array.from({ length: sentences }, () => {
        const voice = Buffer.alloc(4 * second);
        for (let at = 0; at < voice.length; at += 2) voice.writeInt16LE(Math.round(Math.sin(at / 6) * 8000), at);
        return Buffer.concat([voice, Buffer.alloc(second / 2)]);
      }),
    );

  it('goes in pieces of 15 s at most, each cut in a pause, the whole kept', () => {
    const pcm = turn(13); // 58.5 s
    const pieces = speechPieces(pcm);
    expect(pieces.length).toBeGreaterThanOrEqual(4);
    expect(pieces.every((piece) => piece.length <= 15 * second)).toBe(true);
    expect(Buffer.concat(pieces).equals(pcm)).toBe(true);
    let at = 0;
    for (const piece of pieces.slice(0, -1)) {
      at += piece.length;
      // In the half second of quiet after a sentence.
      expect((at / second) % 4.5).toBeGreaterThanOrEqual(4);
    }
  });

  it('goes whole when it is short', () => {
    const pcm = turn(3);
    const pieces = speechPieces(pcm);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.equals(pcm)).toBe(true);
  });
});
