import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createCoachingStore } from './coaching-store.ts';
import { createRulesStore, MAX_PROPOSED } from './rules-store.ts';

describe('rules store', () => {
  it('lets the trader adopt or reject a proposal, then retire an adopted rule, and nothing else', () => {
    const rules = createRulesStore(openDatabase(':memory:'));
    const id = rules.propose('No new entry after 2 losses in the day', 'TTE and AIR on Nov 3', 1)!;
    expect(rules.decide(id, 'retired', 2)).toEqual({ kind: 'refused', from: 'proposed' });
    expect(rules.decide(id, 'adopted', 2)).toEqual({ kind: 'done' });
    expect(rules.adopted().map((r) => r.text)).toEqual(['No new entry after 2 losses in the day']);
    expect(rules.decide(id, 'rejected', 3)).toEqual({ kind: 'refused', from: 'adopted' });
    expect(rules.decide(id, 'retired', 3)).toEqual({ kind: 'done' });
    expect(rules.adopted()).toEqual([]);
    expect(rules.decide('nothing', 'adopted', 4)).toEqual({ kind: 'missing' });
  });

  it('holds back proposals once enough wait, and adopts the trader\'s own rule as written', () => {
    const rules = createRulesStore(openDatabase(':memory:'));
    for (let i = 0; i < MAX_PROPOSED; i++) expect(rules.propose(`Rule ${i}`, 'reason', i)).not.toBeNull();
    expect(rules.propose('One too many', 'reason', 9)).toBeNull();
    rules.add('Stop placed before sending', 10);
    expect(rules.all().find((r) => r.author === 'trader')).toMatchObject({ status: 'adopted', decidedAt: 10, reason: null });
  });

  it('counts the verdicts since a rule was adopted, and those that found it broken', () => {
    const db = openDatabase(':memory:');
    const rules = createRulesStore(db);
    const coaching = createCoachingStore(db);
    const id = rules.propose('Stop placed before sending', 'reason', 1)!;
    coaching.recordReview('before', 'plan_followed', 'Before the rule.', 2, []);
    rules.decide(id, 'adopted', 5);
    coaching.recordReview('kept', 'plan_followed', 'Rule kept.', 6, []);
    coaching.recordReview('broken', 'ignored_invalidation', 'Stop placed after.', 7, [id]);
    expect(rules.all()[0]).toMatchObject({ judged: 2, broken: 1 });
    expect(coaching.review('broken')?.brokenRules).toEqual([id]);
  });
});
