import { useEffect, useState } from 'react';
import { AccountWire, accountChoice, type Account, type Instrument, type LimitConfig, type LiveOutage, type OpenPosition } from '../../shared/schemas.ts';
import { accountMoved, MODE_COPY } from '../../shared/copy.ts';
import { pickAccount, pickedHere } from './shell/AccountSwitcher.tsx';
import { keepNotice } from './shell/use-foot-notice.ts';
import { API, STREAM_EVENT } from '../../shared/api.ts';
import { ACCOUNT_MOVED, ENGINE_DOWN, errorText, getJson, listen, showAccount } from './api.ts';
import { dateFormat } from './format.ts';
import { t } from '../../shared/text.ts';

export const ENGINE_RETRY_MS = 3000;
const COUNTDOWN_TICK_MS = 250;
// The page that picked an account loads again by itself within a second of its opening: past this, it did not.
const OWN_LOAD_MS = 5_000;
const TIME = dateFormat({ hour: '2-digit', minute: '2-digit' });
export const engineRetrying = (seconds = ENGINE_RETRY_MS / 1000) => `${ENGINE_DOWN} ${t('Retrying in {seconds} s.', { seconds })}`;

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
// dropped, and a failure says why in the trader's words. `set` takes the data an action answered with.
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
  useEffect(() => {
    let last: Account | null = null;
    let leaving = false;
    // A click refused for the account it was made on: its words win over those of the change itself.
    const refused = (event: Event) => {
      leaving = true;
      keepNotice({ text: (event as CustomEvent<string>).detail, tone: 'critical' });
      location.reload();
    };
    window.addEventListener(ACCOUNT_MOVED, refused);
    const stop = listen<unknown>(
      STREAM_EVENT.account,
      (data) => {
        if (leaving) return;
        const read = AccountWire.safeParse(data);
        if (read.success) {
          // Another account, in the live one's place or picked on another device: every view starts over on it, and
          // nothing typed or asked for the other one stays on screen. The page that picked it loads again by itself, its
          // step kept first during the setup.
          const now = accountChoice(read.data);
          if (last && accountChoice(last) !== now) {
            leaving = true;
            if (pickedHere.account === now) return void setTimeout(() => location.reload(), OWN_LOAD_MS);
            // Standing in for the live one, its banner says it.
            if (!read.data.standIn) keepNotice({ text: accountMoved(accountChoice(last), now), tone: 'warning' });
            return location.reload();
          }
          last = read.data;
          showAccount(now);
          setAccount(last);
        }
        setEngineReachable(read.success);
      },
      () => setEngineReachable(false),
    );
    return () => {
      stop();
      window.removeEventListener(ACCOUNT_MOVED, refused);
    };
  }, []);
  return { account, engineReachable };
}

// action: a button that mends it from the caution itself.
export type LinkProblem = { title: string; detail: string; action?: { label: string; run: () => void } };

// What opens in the place of the account cut off, and when; after a try where nothing did, why.
function inPlace({ paperAt, simAt, noSim }: LiveOutage): string {
  const said = (at: number | null | undefined, opens: string, opening: string) =>
    at === undefined ? '' : at === null ? ` ${opening}` : ` ${t(noSim ? 'Next try at {time}.' : opens, { time: TIME.format(at) })}`;
  const why = noSim && ` ${paperAt === undefined ? 'The Simulation did not open.' : 'Neither the demo account nor the Simulation opened.'} ${noSim.replace(/[^.]$/, '$&.')}`;
  return `${why ?? ''}${said(paperAt, 'Demo account opens at {time}.', 'Opening the demo account…')}${said(simAt, 'Simulation opens at {time}.', 'Opening the Simulation…')}`;
}

// What keeps the desk from trading on live figures, if anything: shown over the chart.
export function linkProblem(account: Account | null, engineReachable: boolean): LinkProblem | null {
  if (!engineReachable) return { title: 'Engine unreachable', detail: 'Prices and account frozen.' };
  if (account && !account.connected) {
    const choice = accountChoice(account);
    return {
      title: 'IBKR disconnected',
      detail: `Prices frozen, no order can be sent.${inPlace(account)}`,
      action: { label: t('Reconnect the {account}', { account: MODE_COPY[choice].account.toLowerCase() }), run: () => pickAccount(choice) },
    };
  }
  return null;
}
