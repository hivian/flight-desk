import { useEffect, useState } from 'react';
import { API, LOGIN_SILENCE_MS } from '../../../shared/api.ts';
import { MODE_COPY } from '../../../shared/copy.ts';
import { ACCOUNT_CHOICES, type AccountChoice, type MarketFeed, type SessionState } from '../../../shared/schemas.ts';
import { ApiError, deleteJson, errorText, getJson, postJson } from '../api.ts';
import { useDataSources } from '../settings/DataSourcesForm.tsx';
import { DATA_SETTINGS_BLOCK, openSettings } from './open-settings.ts';
import { AccountName, Annunciator } from './Brand.tsx';
import { usePhone } from './use-phone.ts';
import { GatewayScreen } from './GatewayScreen.tsx';
import { Cross, Dialog, Menu } from '../ui.tsx';
import { t } from '../../../shared/text.ts';

const MENU_ID = 'account-menu';
const POLL_MS = 1000;
// While the login window is up, the engine is asked at this pace whether IBKR let the trader in.
const LOGIN_POLL_MS = 3000;
// The engine answers within 20 s: past this the question is lost (a phone changing networks), and asked again.
const LOGIN_ANSWER_MS = 30_000;
// IBKR's daily reset of its European servers: a login during it fails, and a gateway restarted then stays stuck.
const IBKR_RESET_NOTE = 'IBKR resets its servers every day from 06:25 to 07:45. Logins fail during that time: wait until it is over.';
const option = 'flex w-full items-baseline justify-between gap-4 rounded-control px-2 py-1.5 text-left hover:bg-raised';

// The login under way, kept for its tab: a phone short of memory loads the page again behind the app that gives the code,
// and the login goes on where it was. Its window's id, and when it last asked: closed on purpose, or silent for so long that
// the engine gave the login up, it does not come back.
const UNDER_WAY = 'flight-desk:live-login';
export function liveLoginUnderWay(): string | null {
  try {
    const { id, at } = JSON.parse(sessionStorage.getItem(UNDER_WAY)!) as { id: string; at: number };
    return Date.now() - at < LOGIN_SILENCE_MS ? id : null;
  } catch {
    return null;
  }
}
// A browser that refuses to keep anything logs in all the same, a reload losing the login as before.
function keepUnderWay(id: string | null): void {
  try {
    if (id) sessionStorage.setItem(UNDER_WAY, JSON.stringify({ id, at: Date.now() }));
    else sessionStorage.removeItem(UNDER_WAY);
  } catch {
    // Nothing kept.
  }
}

const pause = () => new Promise((resolve) => setTimeout(resolve, POLL_MS));

// An account picked from elsewhere on the page (the cautions of a cut link), as its menu item does. stay: the one standing
// in for the live account, kept for good.
type Pick = { mode: AccountChoice; stay?: true };
const PICK = 'desk:pick-account';
export const pickAccount = (mode: AccountChoice, stay?: true) => window.dispatchEvent(new CustomEvent<Pick>(PICK, { detail: { mode, ...(stay && { stay }) } }));

// The account being opened from this page, which then loads again by itself (below, and the setup's): a change to any other
// comes from elsewhere (useAccount).
export const pickedHere: { account: AccountChoice | null } = { account: null };

// switching: the request under way; waiting: the engine opening the account, which may take minutes (IBKR cut from its
// servers), another account pickable meanwhile.
type SwitchState = { kind: 'idle' } | { kind: 'switching' } | { kind: 'waiting'; to: AccountChoice } | { kind: 'failed'; message: string };

// The Simulation beside its lamp: its source and delay, or why its stream is cut.
function feedTitle(feed: MarketFeed): string {
  const held = t('Alpaca feed (SIP, 15 min delayed): {streamed} of {limit} symbols streaming, {polled} refreshed every minute.', { streamed: feed.streamed, limit: feed.limit, polled: feed.polled });
  return feed.problem ? `${held}\n${feed.problem}` : held;
}

// The account the desk trades, picked as on TradingView's broker panel: IBKR's paper or live one, or the Simulation, in
// one click; the live one opens its login window when IBKR has not let the trader in yet. The Simulation runs on the
// real US prices of Alpaca: without its keys, its entry leads to them. standIn: it is open in the place of the live one
// cut off.
export function AccountSwitcher({ mode, connected, feed, standIn = false }: { mode: AccountChoice; connected: boolean; feed?: MarketFeed | undefined; standIn?: boolean }) {
  const phone = usePhone();
  const [state, setState] = useState<SwitchState>({ kind: 'idle' });
  const alpacaKeys = useDataSources()?.news.configured ?? false;
  // The live gateway waits for its IBKR login: its window comes up here, as a broker's login on TradingView.
  const [loggingIn, setLoggingIn] = useState(() => liveLoginUnderWay() !== null);
  const fail = (failure: unknown) => setState({ kind: 'failed', message: errorText(failure) });

  const switchTo = (next: AccountChoice, stay?: true) => {
    pickedHere.account = next;
    setState({ kind: 'switching' });
    postJson(API.accountSwitch, { mode: next, confirmLive: next === 'live', stay }).then(
      () => {
        setLoggingIn(false);
        // The account standing in kept: it is open already, and what the trader typed on it stays.
        setState(stay ? { kind: 'idle' } : { kind: 'waiting', to: next });
      },
      (failure: unknown) => {
        if (failure instanceof ApiError && failure.body.needsLogin) {
          setLoggingIn(true);
          setState({ kind: 'idle' });
          return;
        }
        fail(failure);
      },
    );
  };

  const live = mode === 'live';
  const changing = state.kind === 'switching' || state.kind === 'waiting';
  useEffect(() => {
    // Over, whatever came of it; not as this menu comes up, the setup opening an account of its own.
    if (changing)
      return () => {
        pickedHere.account = null;
      };
    const asked = (event: Event) => {
      const { mode: next, stay } = (event as CustomEvent<Pick>).detail;
      switchTo(next, stay);
    };
    window.addEventListener(PICK, asked);
    return () => window.removeEventListener(PICK, asked);
  }, [changing]);
  // The IBKR session of the account in use closes; the desk stays without broker until an account is picked again.
  const logout = () => {
    setState({ kind: 'switching' });
    postJson(API.accountLogout, {}).then(() => setState({ kind: 'idle' }), fail);
  };

  // Once the engine is done opening the account, the page reloads: every view starts over from it. A pick that did not
  // open says why, the desk still where it was.
  useEffect(() => {
    if (state.kind !== 'waiting') return;
    let stopped = false;
    void (async () => {
      for (;;) {
        await pause();
        const session = await getJson<SessionState>(API.session).catch(() => null);
        if (stopped) return;
        // No answer: the engine is swapping its server.
        if (!session || session.switching) continue;
        if (session.failure && session.mode === mode) return setState({ kind: 'failed', message: session.failure });
        return location.reload();
      }
    })();
    return () => {
      stopped = true;
    };
  }, [state, mode]);

  return (
    <div className="relative">
      <Menu
        id={MENU_ID}
        label="Switch account"
        button={
          // The account as an annunciator: green for the paper one, red for the one that trades real money, amber while
          // it changes, has no IBKR session or stands in for the live one.
          <Annunciator
            lamp={changing || !connected || standIn || (feed && feed.state !== 'live') ? 'amber' : live ? 'red' : 'green'}
            title={!connected ? t('{account}: no IBKR session. Reconnect it from this menu.', { account: MODE_COPY[mode].account }) : feed ? feedTitle(feed) : undefined}
          >
            {/* A narrow bar keeps the tag's room for the chart's tools, a phone's for the stock's next report. */}
            {changing ? 'Switching…' : !connected ? 'Disconnected' : phone ? MODE_COPY[mode].lamp : <AccountName mode={mode} tag="max-[1279px]:hidden" />}
            {/* The delay is told once, by the stock's quote tag; the account says only a cut stream. */}
            {!changing && feed && feed.state !== 'live' && <span className="font-normal normal-case opacity-80">stream cut</span>}
          </Annunciator>
        }
      >
        <div role="menu" aria-label="Accounts" className="grid w-72">
          {ACCOUNT_CHOICES.map((each) => {
            // The Simulation without Alpaca's keys: its entry leads to them, in Settings › Data.
            const needsKeys = each === 'sim' && !alpacaKeys && mode !== 'sim';
            return (
              <button
                key={each}
                type="button"
                role="menuitemradio"
                aria-checked={each === mode}
                popoverTarget={MENU_ID}
                popoverTargetAction="hide"
                // Disconnected, the account in use is picked again to reconnect it; while another one opens, to stay on it.
                disabled={(each === mode && connected && state.kind !== 'waiting') || state.kind === 'switching'}
                onClick={() => (needsKeys ? openSettings(DATA_SETTINGS_BLOCK) : switchTo(each))}
                className={`${option} ${each === mode ? 'text-set' : 'text-ink-2'}`}
              >
                <span>{each === mode && !connected ? t('Reconnect the {account}', { account: MODE_COPY[each].account.toLowerCase() }) : <AccountName mode={each} />}</span>
                <span className="shrink-0 text-2xs text-muted">{needsKeys ? 'needs free Alpaca keys' : MODE_COPY[each].money}</span>
              </button>
            );
          })}
          {/* The simulation has no IBKR session to close. */}
          {connected && mode !== 'sim' && (
            <button
              type="button"
              role="menuitem"
              popoverTarget={MENU_ID}
              popoverTargetAction="hide"
              disabled={state.kind === 'switching'}
              onClick={logout}
              className={`${option} mt-1 border-t border-rule text-ink-2`}
            >
              Log out
            </button>
          )}
        </div>
      </Menu>
      {/* Under the annunciator, over the page: a long message would push the bar about. */}
      {state.kind === 'failed' && (
        <div role="alert" className="absolute top-full right-0 z-30 mt-1 flex w-72 items-start gap-2 rounded-control border border-critical bg-panel p-2 text-2xs text-critical-ink shadow-pop">
          <span className="flex-1">{state.message}</span>
          <button type="button" aria-label="Close the message" onClick={() => setState({ kind: 'idle' })} className="text-muted hover:text-ink">
            <Cross />
          </button>
        </div>
      )}
      {loggingIn && (
        <LiveLogin
          error={state.kind === 'failed' ? state.message : null}
          onClose={() => {
            setLoggingIn(false);
            setState({ kind: 'idle' });
          }}
          onWaiting={() => setState({ kind: 'idle' })}
          onReady={() => {
            setLoggingIn(false);
            switchTo('live');
          }}
          onFailed={fail}
        />
      )}
    </div>
  );
}

type LiveLoginProps = {
  error: string | null;
  onClose: () => void;
  // Nothing went wrong: IBKR has not let the trader in yet, or the account is opening.
  onWaiting: () => void;
  // The live account is ready: whoever shows this window takes it off the screen and opens the account, as on a pick.
  onReady: () => void;
  onFailed: (failure: unknown) => void;
};
// The live gateway's own window, for its IBKR login. The engine is asked whether the account is ready until it is, and
// opens nothing by itself: this window closed before, or its page gone, the account never opens.
export function LiveLogin({ error, onClose, onWaiting, onReady, onFailed }: LiveLoginProps) {
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    // Named, for the engine to tell it from another page's: one closing leaves the other's login alone. Not randomUUID,
    // which a page in plain HTTP does not have.
    const id = liveLoginUnderWay() ?? `${Date.now()}-${Math.random()}`;
    const asked = `${API.liveLogin}/${id}`;
    keepUnderWay(id);
    let busy = false;
    let over = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      keepUnderWay(id);
      postJson<{ ready: boolean }>(asked, {}, AbortSignal.timeout(LOGIN_ANSWER_MS)).then(
        ({ ready }) => {
          busy = false;
          if (over) return;
          if (!ready) {
            setOpening(true);
            return onWaiting();
          }
          over = true;
          clearInterval(timer);
          onReady();
        },
        (failure: unknown) => {
          busy = false;
          if (over) return;
          setOpening(false);
          if (failure instanceof ApiError && failure.body.needsLogin) return onWaiting();
          onFailed(failure);
        },
      );
    }, LOGIN_POLL_MS);
    return () => {
      clearInterval(timer);
      keepUnderWay(null);
      // Unheard, the engine gives the account up by itself after a while.
      if (!over) deleteJson(asked).catch(() => undefined);
      over = true;
    };
  }, []);
  return (
    <Dialog open label="Live account login" onClose={onClose} className="mt-[4vh] w-fit max-w-[calc(100vw-32px)]">
      <div className="grid gap-4 border-t-4 border-critical p-5">
        <h2 className="font-bold text-ink">Live account login</h2>
        {/* Lower while a phone's keyboard is up: the field and its button stay above it. */}
        <GatewayScreen
          className="aspect-[5/4] max-h-[min(560px,max(120px,70vh_-_var(--keyboard,0px)))]"
          aside={
            <>
              {opening && (
                <p role="status" className="text-good-ink">
                  Logged in: switching to live…
                </p>
              )}
              {error && <p className="text-2xs text-critical-ink">{error}</p>}
              <p className="text-2xs text-muted">{IBKR_RESET_NOTE}</p>
              <button type="button" onClick={onClose} className="justify-self-start btn btn-ghost">
                Cancel
              </button>
            </>
          }
        />
      </div>
    </Dialog>
  );
}
