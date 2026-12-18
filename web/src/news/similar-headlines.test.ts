import { describe, expect, it } from 'vitest';
import type { NewsItem } from '../../../shared/schemas.ts';
import { storiesOf } from './similar-headlines.ts';

const item = (id: number, headline: string, createdAt: string): NewsItem => ({
  id,
  headline,
  summary: '',
  url: '',
  symbols: [],
  createdAt,
  category: 'markets',
});

describe('similar headlines', () => {
  it('tells a story once, with the count of the headlines that retold it within half an hour', () => {
    const stories = storiesOf([
      item(3, 'Fed holds rates steady, signals two cuts in 2027', '2026-11-10T15:10:00Z'),
      item(2, 'Fed holds rates steady and signals two cuts for 2027', '2026-11-10T15:00:00Z'),
      item(1, 'Fed holds rates steady, signals two cuts in 2027', '2026-11-10T14:00:00Z'),
      item(0, 'Nvidia shares jump after earnings beat', '2026-11-10T15:05:00Z'),
    ]);
    expect(stories.map((s) => [s.item.id, s.retold])).toEqual([
      [3, 1],
      [1, 0],
      [0, 0],
    ]);
  });
});
