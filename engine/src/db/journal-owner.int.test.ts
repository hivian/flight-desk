import { describe, expect, it } from 'vitest';
import { openDatabase } from './database.ts';
import { claimJournal, journalRefusal, OTHER_ACCOUNT_JOURNAL } from './journal-owner.ts';

describe('journal owner', () => {
  it('binds a journal to the account that first opens it, and refuses any other account afterwards', () => {
    const db = openDatabase(':memory:');
    // Connected to and never opened (a live login given up, a wrong username): the journal is still anybody's.
    expect(journalRefusal(db, 'paper', 'DU222')).toBeNull();
    expect(journalRefusal(db, 'paper', 'DU111')).toBeNull();
    claimJournal(db, 'paper', 'DU111');
    expect(journalRefusal(db, 'paper', 'DU111')).toBeNull();
    // Another paper account, or the live one on the paper journal.
    expect(journalRefusal(db, 'paper', 'DU222')).toBe(OTHER_ACCOUNT_JOURNAL);
    expect(journalRefusal(db, 'live', 'U333')).toBe(OTHER_ACCOUNT_JOURNAL);
    // Its owner is never written over.
    claimJournal(db, 'live', 'U333');
    expect(journalRefusal(db, 'paper', 'DU111')).toBeNull();
  });
});
