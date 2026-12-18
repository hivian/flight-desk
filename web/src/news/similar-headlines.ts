import { MINUTE_MS } from '../../../shared/time.ts';
import type { NewsItem } from '../../../shared/schemas.ts';

// Two headlines on the same story: within half an hour, and sharing most of their words.
const SAME_STORY_MS = 30 * MINUTE_MS;
const SAME_STORY_OVERLAP = 0.55;
const MIN_WORD_LENGTH = 3;
const COMMON_WORDS = new Set(
  'the and for are was were been has have had will says said after before with its this that these those new over into against from amid'.split(' '),
);

const wordsOf = (headline: string) =>
  new Set(
    headline
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length >= MIN_WORD_LENGTH && !COMMON_WORDS.has(word)),
  );

const overlap = (a: Set<string>, b: Set<string>) => {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  const all = a.size + b.size - shared;
  return all === 0 ? 0 : shared / all;
};

// The headlines, newest first, each story once: its first headline, with the count of the others that told it again.
export function storiesOf(items: readonly NewsItem[]): { item: NewsItem; retold: number }[] {
  const stories: { item: NewsItem; retold: number; words: Set<string>; at: number }[] = [];
  for (const item of items) {
    const words = wordsOf(item.headline);
    const at = Date.parse(item.createdAt);
    const same = stories.find((story) => Math.abs(story.at - at) < SAME_STORY_MS && overlap(story.words, words) > SAME_STORY_OVERLAP);
    if (same) same.retold++;
    else stories.push({ item, retold: 0, words, at });
  }
  return stories.map(({ item, retold }) => ({ item, retold }));
}
