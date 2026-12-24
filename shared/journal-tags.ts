import { z } from 'zod';

// The trader's two closed lists, kept in the Rules view with the page's preferences (the same on every account): the
// setups a trade is taken on, and the mistakes a closed trade shows. A decision or a trade keeps a tag's id, so a
// rename follows on every trade; a retired tag is offered no more and still names the trades that carry it.
export const JOURNAL_TAGS_PREF = 'journal-tags';
export const TAG_NAME_MAX = 40;
export const MAX_TAGS = 30;
export const TagId = z.string().regex(/^[a-z0-9-]{1,40}$/);
const Tag = z.object({ id: TagId, name: z.string().trim().min(1).max(TAG_NAME_MAX), retired: z.boolean().default(false) });
export type JournalTag = z.infer<typeof Tag>;
const JournalTags = z.object({ setups: z.array(Tag).max(MAX_TAGS), mistakes: z.array(Tag).max(MAX_TAGS) });
export type JournalTags = z.infer<typeof JournalTags>;

const SETUPS = { breakout: 'Breakout', support: 'Support bounce', pullback: 'Pullback', reversal: 'Reversal' };
const MISTAKES = {
  'early-entry': 'Early entry',
  'moved-stop': 'Stop moved',
  oversize: 'Size too big',
  'early-exit': 'Exit too early',
  'off-plan': 'Off plan',
  fomo: 'FOMO',
};
const listOf = (names: Record<string, string>): JournalTag[] => Object.entries(names).map(([id, name]) => ({ id, name, retired: false }));

// The lists kept, or the ones the trader starts from.
export const journalTagsOf = (stored: unknown): JournalTags => JournalTags.safeParse(stored).data ?? { setups: listOf(SETUPS), mistakes: listOf(MISTAKES) };

// A tag's name, a retired one's too; the id itself for one the list no longer holds.
export const tagName = (tags: readonly JournalTag[], id: string) => tags.find((tag) => tag.id === id)?.name ?? id;
