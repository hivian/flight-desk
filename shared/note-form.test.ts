import { describe, expect, it } from 'vitest';
import { noteBrief, noteText } from './note-form.ts';

// An invented week, as Hermes records it: he leaves out the bold his own answer had.
const TOP = `Weekly review, week of March 2, 2026: 9 trades — 3 plans followed

- What is happening: 6 of the 9 trades were closed by hand, for −1.35 R. Best trade: KO, held 4 days, +1.80 R.
- Why it matters: on Wednesday, Mar 4, alone, 5 trades where the limit is 3, 2 of them won, −1.70 R.
- My reading: the dominant error is leaving before the stop.
- What will decide it (next week): the exit left to the stop or the target, on every trade.
- For you: PEP, bought elsewhere, weighs 12% of the account, without a stop.
- Follow-up: last advice (a stop on PEP) not applied.`;
const DETAIL = `- Trades of the week (Mon Mar 2 to Fri Mar 6): 9 trades, 7 from the ticket: KO in 61.20 out 64.05.
- Where the week made and lost money: 2 h to 1 day 3 trades, 2 wins, −0.27%.`;
const WEEK = `${TOP}\n\n## Detail\n\n${DETAIL}`;
const weekly = (body: string) => ({ kind: 'weekly' as const, body });
const figures = (text: string) => text.match(/\d+(?:[.:]\d+)?/g);

describe('the form of the daily signal and of the weekly review', () => {
  it('puts the title and the label of each bullet in bold, and changes nothing else', () => {
    const text = noteText(weekly(WEEK));
    expect(text.split('\n')[0]).toBe('**Weekly review, week of March 2, 2026: 9 trades — 3 plans followed**');
    expect(text).toContain('- **What is happening**: 6 of the 9 trades');
    expect(text).toContain('- **What will decide it** (next week): the exit left to the stop');
    expect(text).toContain('- **Trades of the week** (Mon Mar 2 to Fri Mar 6): 9 trades');
    expect(text.replaceAll('**', '')).toBe(WEEK);
    expect(noteText({ kind: 'signal', body: 'Daily signal, March 3, 2026: KO — calm\n\n- For you: nothing.' })).toBe('**Daily signal, March 3, 2026: KO — calm**\n\n- **For you**: nothing.');
  });

  it('puts the bold once, whatever Hermes wrote of it', () => {
    const once = noteText(weekly(WEEK));
    expect(noteText(weekly(once))).toBe(once);
    expect(noteText(weekly('**Week**\n\n- **For you**: PEP.\n- Follow-up: none.'))).toBe('**Week**\n\n- **For you**: PEP.\n- **Follow-up**: none.');
    expect(noteText(weekly('## Week\n\n- For you: PEP.'))).toBe('**Week**\n\n- **For you**: PEP.');
    // Its title forgotten, a bullet is no title.
    expect(noteText(weekly('- For you: PEP.\n- Follow-up: none.'))).toBe('- **For you**: PEP.\n- **Follow-up**: none.');
  });

  it('leaves alone a bullet with no label, a long first paragraph and the other notes', () => {
    const plain = '- MCD, KO and PEP held all week.\n- In at 10:35, out at 12:40.\n- confirmed if it closes above the high of the second week of March, and there only: 64.05.';
    expect(noteText(weekly(`**Week**\n\n${plain}`))).toBe(`**Week**\n\n${plain}`);
    const paragraph = `Daily signal, March 3, 2026: nothing passes the filter. ${'IBKR did not answer. '.repeat(12)}`.trim();
    expect(noteText({ kind: 'signal', body: paragraph })).toBe(paragraph);
    for (const kind of ['note', 'conversation', 'review'] as const) expect(noteText({ kind, body: WEEK })).toBe(WEEK);
  });

  it('sends what comes before the detail and says where the rest is, every figure of it there', () => {
    const brief = noteBrief(weekly(WEEK));
    expect(brief.replaceAll('**', '')).toBe(`${TOP}\n\nThe rest is on the desk.`);
    expect(figures(brief)).toEqual(figures(TOP));
    expect(brief.length).toBeLessThan(2000);
    expect(noteBrief(weekly(WEEK.replace('## Detail', '## **Detail**')))).toBe(brief);
  });

  it('sends the whole of a review with no detail: forgotten, a week without a trade, one of before', () => {
    const forgotten = `${TOP}\n\n${DETAIL}`;
    expect(noteBrief(weekly(forgotten)).replaceAll('**', '')).toBe(forgotten);
    const quiet = 'Weekly review, week of March 9, 2026: no trade\n\n- Follow-up: last advice kept.';
    expect(noteBrief(weekly(quiet))).toBe('**Weekly review, week of March 9, 2026: no trade**\n\n- **Follow-up**: last advice kept.');
    const before = '**Week of 2 Mar: 9 trades, 3 plans followed**\nDominant error: out by hand.\nTo work on: the stop.\n\nTrades of the week. 9 trades.';
    expect(noteBrief(weekly(before))).toBe(before);
    // Nothing above the detail, or nothing under it: no message without its text, nor a rest that is not there.
    expect(noteBrief(weekly('## Detail\n\nThe week.'))).toContain('The week.');
    expect(noteBrief(weekly('Week\n\n## Detail\n'))).toBe('**Week**');
  });
});
