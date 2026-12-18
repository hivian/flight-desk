import { useEffect, useState } from 'react';
import { errorText, getJson } from '../api.ts';

// A resource of the engine read again every so often, and again when `revision` changes (the run's clock moved). A
// null url reads nothing.
export function usePolled<T>(url: string | null, everyMs: number, revision: unknown = null) {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({ url, data: null, error: null });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (url === null) return;
    let cancelled = false;
    const load = () =>
      getJson<T>(url).then(
        (data) => !cancelled && setState({ url, data, error: null }),
        (failure: unknown) => !cancelled && setState((current) => ({ url, data: current.url === url ? current.data : null, error: errorText(failure) })),
      );
    void load();
    const timer = setInterval(load, everyMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [url, everyMs, revision, generation]);
  const current = state.url === url;
  return { data: current ? state.data : null, error: current ? state.error : null, reload: () => setGeneration((n) => n + 1) };
}
