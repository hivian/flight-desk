import { describe, expect, it } from 'vitest';
import { openDatabase } from './database.ts';
import { claimJournal, OTHER_ACCOUNT_JOURNAL } from './journal-owner.ts';

describe('journal owner', () => {
  it('binds a journal to the account that first opens it, and refuses any other account afterwards', () => {
    const db = openDatabase(':memory:');
    expect(claimJournal(db, 'paper', 'DU111')).toBeNull();
    expect(claimJournal(db, 'paper', 'DU111')).toBeNull();
    // Another paper account, or the live one on the paper journal.
    expect(claimJournal(db, 'paper', 'DU222')).toBe(OTHER_ACCOUNT_JOURNAL);
    expect(claimJournal(db, 'live', 'U333')).toBe(OTHER_ACCOUNT_JOURNAL);
  });
});
