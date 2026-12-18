import { useEffect, useSyncExternalStore } from 'react';
import { API } from '../../shared/api.ts';
import { type RuleDecision, type TradingRule } from '../../shared/schemas.ts';
import { errorText, getJson, patchJson, postJson } from './api.ts';
import { t } from '../../shared/i18n.ts';

// The rules of process, from the engine, held once for the whole page: a rule adopted in Analyse shows at once in the
// ticket's reminder and in the Trades view. Every change answers with the whole list.
type RulesState = { rules: TradingRule[] | null; error: string | null };
let state: RulesState = { rules: null, error: null };
let loading = false;
const listeners = new Set<() => void>();
const set = (next: RulesState) => {
  state = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function load() {
  if (loading || state.rules !== null) return;
  loading = true;
  getJson<TradingRule[]>(API.rules)
    .then(
      (rules) => set({ rules, error: null }),
      (failure: unknown) => set({ ...state, error: t('Règles non chargées : {error}', { error: errorText(failure) }) }),
    )
    .finally(() => {
      loading = false;
    });
}

const apply = (request: Promise<TradingRule[]>) =>
  request.then(
    (rules) => set({ rules, error: null }),
    (failure: unknown) => {
      set({ ...state, error: errorText(failure) });
      throw failure;
    },
  );

export function useRules() {
  const { rules, error } = useSyncExternalStore(subscribe, () => state);
  useEffect(load, []);
  return {
    rules,
    error,
    add: (text: string) => apply(postJson(API.rules, { text })),
    decide: (id: string, status: RuleDecision['status']) => apply(patchJson(`${API.rules}/${encodeURIComponent(id)}`, { status })),
  };
}
