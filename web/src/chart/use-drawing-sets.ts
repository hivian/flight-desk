import { useCallback, useEffect, useState } from 'react';
import type { DrawingSet } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { deleteJson, errorText, getJson, postJson } from '../api.ts';

// The trader's sets of drawings, from the engine: read once, then after each save or removal. A set applied draws the
// engine's new drawings: the chart is asked to read them again (`onApplied`).
export function useDrawingSets(onApplied: () => void) {
  const [sets, setSets] = useState<DrawingSet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    getJson<DrawingSet[]>(API.drawingSets).then(
      (list) => {
        setSets(list);
        setError(null);
      },
      (failure: unknown) => setError(errorText(failure)),
    );
  }, []);
  useEffect(refresh, [refresh]);
  const run = async (request: Promise<unknown>) => {
    try {
      await request;
      setError(null);
    } catch (failure) {
      setError(errorText(failure));
      throw failure;
    }
  };
  return {
    sets,
    error,
    save: (name: string, symbol: string, lastPrice: number | null) => run(postJson(API.drawingSets, { name, symbol, lastPrice })).then(refresh),
    apply: (set: DrawingSet, symbol: string, scale: number) => run(postJson(`${API.drawingSets}/${set.id}/apply`, { symbol, scale })).then(onApplied),
    remove: (set: DrawingSet) => run(deleteJson(`${API.drawingSets}/${set.id}`)).then(refresh),
  };
}
