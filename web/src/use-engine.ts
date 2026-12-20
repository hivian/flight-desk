import { useEffect, useState } from 'react';
import { AccountWire, accountChoice, type Account, type Instrument, type LimitConfig, type OpenPosition } from '../../shared/schemas.ts';
import { MODE_COPY } from '../../shared/copy.ts';
import { reconnect } from './shell/AccountSwitcher.tsx';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { ENGINE_DOWN, errorText, getJson, listen } from './api.ts';
import { t } from '../../shared/i18n.ts';

export const ENGINE_RETRY_MS = 3000;
const COUNTDOWN_TICK_MS = 250;
export const engineRetrying = (seconds = ENGINE_RETRY_MS / 1000) => `${t(ENGINE_DOWN)} ${t('Nouvel essai dans {seconds} s.', { seconds })}`;

// The whole seconds left before a retry due at `retryAt` (none: 0), counted down as they pass, from the start again
// with each new attempt; never below one while a retry is due.
export function useRetryCountdown(retryAt: number | null): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (retryAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(timer);
  }, [retryAt]);
  return retryAt === null ? 0 : Math.max(1, Math.ceil((retryAt - now) / 1000));
}

// A view's data from the engine, asked again whenever its address changes; an answer for an address left behind is
// dropped, and a failure says why in the trader's language. `set` takes the data an action answered with.
export function useEngineData<T>(url: string) {
  const [state, setState] = useState<{ url: string; data: T | null; error: string | null }>({ url, data: null, error: null });
  useEffect(() => {
    let cancelled = false;
    getJson<T>(url).then(
      (data) => !cancelled && setState({ url, data, error: null }),
      (failure: unknown) => !cancelled && setState({ url, data: null, error: errorText(failure) }),
    );
    return () => {
      cancelled = true;
    };
  }, [url]);
  const current = state.url === url;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    set: (data: T) => setState({ url, data, error: null }),
    fail: (failure: unknown) => setState((s) => ({ ...s, error: errorText(failure) })),
  };
}

// The engine starts following a position's stock on its own; reload the list when one shows up.
export function useEngineSetup(positions: readonly OpenPosition[]) {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [limitConfig, setLimitConfig] = useState<LimitConfig | null>(null);
  // When the next attempt is due, while the engine is away.
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const seconds = useRetryCountdown(retryAt);
  const [generation, setGeneration] = useState(0);
  const loaded = limitConfig !== null;
  const missing = loaded
    ? positions
        .filter((p) => p.tracked && !instruments.some((i) => i.symbol === p.symbol))
        .map((p) => p.symbol)
        .join()
    : '';

  useEffect(() => {
    if (missing) setGeneration((current) => current + 1);
  }, [missing]);

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const [loadedInstruments, loadedLimits] = await Promise.all([
          getJson<Instrument[]>(API.instruments),
          getJson<LimitConfig>(API.limits),
        ]);
        if (cancelled) return;
        setInstruments(loadedInstruments);
        setLimitConfig(loadedLimits);
        setRetryAt(null);
      } catch {
        if (cancelled) return;
        setRetryAt(Date.now() + ENGINE_RETRY_MS);
        retry = setTimeout(load, ENGINE_RETRY_MS);
      }
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [generation]);

  return { instruments, updateInstruments: setInstruments, limitConfig, replaceLimits: setLimitConfig, error: retryAt === null ? null : engineRetrying(seconds) };
}

// The stream reconnects on its own; until it does, the account on screen is the last one received. An account the
// page cannot read (an engine updated under a page left open) counts as out of reach: its figures are no longer live.
export function useAccount(): { account: Account | null; engineReachable: boolean } {
  const [account, setAccount] = useState<Account | null>(null);
  const [engineReachable, setEngineReachable] = useState(true);
  useEffect(
    () =>
      listen<unknown>(
        STREAM_EVENT.account,
        (data) => {
          const read = AccountWire.safeParse(data);
          if (read.success) setAccount(read.data);
          setEngineReachable(read.success);
        },
        () => setEngineReachable(false),
      ),
    [],
  );
  return { account, engineReachable };
}

// action: a button that mends it from the caution itself.
export type LinkProblem = { title: string; detail: string; action?: { label: string; run: () => void } };

// What keeps the desk from trading on live figures, if anything: shown over the chart.
export function linkProblem(account: Account | null, engineReachable: boolean): LinkProblem | null {
  if (!engineReachable) return { title: t('Moteur injoignable'), detail: t('Cours et compte figés.') };
  if (account && !account.connected) {
    const label = t('Reconnecter le {account}', { account: MODE_COPY[accountChoice(account)].account.toLowerCase() });
    return { title: t('IBKR déconnecté'), detail: t('Cours figés, aucun ordre ne part.'), action: { label, run: reconnect } };
  }
  return null;
}
