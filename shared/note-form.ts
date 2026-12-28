import { aboveDetail } from './analysis-record.ts';
import type { CoachingKind, CoachingNote } from './schemas.ts';

// The form the daily signal and the weekly review share: a title, a blank line, bullets that each open with a label; the
// review's figures under a "Detail" heading. The desk puts the bold itself: Hermes leaves it out of what he records.
const FORMED: readonly CoachingKind[] = ['signal', 'weekly'];
// A longer first line is a paragraph, as some notes of before are.
const TITLE_MAX = 200;
// "- What will decide it (next week): " : the label, then what qualifies it. Not the colon of a time.
const LABEL = /^(\s*[-*•]\s+)([^\s*:(][^*:(]{0,47}?)(?=\s*(?:\([^)]*\))?\s*:\s)/u;

export const REST_ON_DESK = 'The rest is on the desk.';

type Written = Pick<CoachingNote, 'kind' | 'body'>;

// A note as the trader reads it, its words untouched.
export function noteText({ kind, body }: Written): string {
  if (!FORMED.includes(kind)) return body;
  const [first = '', ...rest] = body.trim().split('\n');
  const title = first.replace(/^#+\s+/, '');
  const plain = title.length > TITLE_MAX || title.includes('**') || /^[-*•]\s/.test(title);
  return [plain ? title : `**${title}**`, ...rest].map((line) => line.replace(LABEL, '$1**$2**')).join('\n');
}

// The same as a message: down to its detail, and where the rest is.
export function noteBrief(note: Written): string {
  const text = noteText(note);
  if (!FORMED.includes(note.kind)) return text;
  const { above, detail } = aboveDetail(text);
  return above && detail ? `${above}\n\n${REST_ON_DESK}` : above || text;
}
