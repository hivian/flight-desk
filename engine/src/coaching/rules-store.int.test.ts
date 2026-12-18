import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.ts';
import { createCoachingStore } from './coaching-store.ts';
import { createRulesStore, MAX_PROPOSED } from './rules-store.ts';

describe('rules store', () => {
  it('lets the trader adopt or reject a proposal, then retire an adopted rule, and nothing else', () => {
    const rules = createRulesStore(openDatabase(':memory:'));
    const id = rules.propose('Pas de nouvelle entrée après 2 pertes dans la journée', 'TTE et AIR le 3 nov.', 1)!;
    expect(rules.decide(id, 'retired', 2)).toEqual({ kind: 'refused', from: 'proposed' });
    expect(rules.decide(id, 'adopted', 2)).toEqual({ kind: 'done' });
    expect(rules.adopted().map((r) => r.text)).toEqual(['Pas de nouvelle entrée après 2 pertes dans la journée']);
    expect(rules.decide(id, 'rejected', 3)).toEqual({ kind: 'refused', from: 'adopted' });
    expect(rules.decide(id, 'retired', 3)).toEqual({ kind: 'done' });
    expect(rules.adopted()).toEqual([]);
    expect(rules.decide('nothing', 'adopted', 4)).toEqual({ kind: 'missing' });
  });

  it('holds back proposals once enough wait, and adopts the trader\'s own rule as written', () => {
    const rules = createRulesStore(openDatabase(':memory:'));
    for (let i = 0; i < MAX_PROPOSED; i++) expect(rules.propose(`Règle ${i}`, 'motif', i)).not.toBeNull();
    expect(rules.propose('Une de trop', 'motif', 9)).toBeNull();
    rules.add('Stop posé avant d’envoyer', 10);
    expect(rules.all().find((r) => r.author === 'trader')).toMatchObject({ status: 'adopted', decidedAt: 10, reason: null });
  });

  it('counts the verdicts since a rule was adopted, and those that found it broken', () => {
    const db = openDatabase(':memory:');
    const rules = createRulesStore(db);
    const coaching = createCoachingStore(db);
    const id = rules.propose('Stop posé avant d’envoyer', 'motif', 1)!;
    coaching.recordReview('before', 'plan_followed', 'Avant la règle.', 2, []);
    rules.decide(id, 'adopted', 5);
    coaching.recordReview('kept', 'plan_followed', 'Règle tenue.', 6, []);
    coaching.recordReview('broken', 'ignored_invalidation', 'Stop posé après.', 7, [id]);
    expect(rules.all()[0]).toMatchObject({ judged: 2, broken: 1 });
    expect(coaching.review('broken')?.brokenRules).toEqual([id]);
  });
});
