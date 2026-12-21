import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { MODE_COPY, SIM_PRICES_COPY } from '../../../shared/copy.ts';
import { ACCOUNT_CHOICES, SIM_PRICES, type AccountChoice, type MarketFeed, type SessionState, type SimPrices } from '../../../shared/schemas.ts';
import { ApiError, errorText, getJson, postJson } from '../api.ts';
import { Annunciator } from './Brand.tsx';
import { GatewayScreen } from './GatewayScreen.tsx';
import { Dialog, Menu } from '../ui.tsx';
import { msg, t } from '../../../shared/i18n.ts';

const MENU_ID = 'account-menu';
const POLL_MS = 1000;
// While the login window is up, the switch is tried again at this pace: it goes through once IBKR lets the trader in.
const LOGIN_POLL_MS = 3000;
// How long the desk keeps asking to go back to paper while the engine still swaps to the live account.
const BACK_TO_PAPER_TRIES = 30;
const BACK_TO_PAPER_FAILED = msg('Le poste est passé sur le compte réel : repasse en démo depuis ce menu.');
// IBKR's daily reset of its European servers: a login during it fails, and a gateway restarted then stays stuck.
const IBKR_RESET_NOTE = msg('IBKR réinitialise ses serveurs chaque jour de 06:25 à 07:45 : une connexion pendant ce temps échoue, attends la fin.');
const option = 'flex w-full items-baseline justify-between gap-4 rounded-control px-2 py-1.5 text-left hover:bg-raised';

const pause = () => new Promise((resolve) => setTimeout(resolve, POLL_MS));

// The account in use opened again from elsewhere on the page (the caution of a cut link), as its menu item does.
const RECONNECT = 'desk:reconnect';
export const reconnect = () => window.dispatchEvent(new Event(RECONNECT));

// switching: the request under way; waiting: the engine opening the account, which may take minutes (IBKR cut from its
// servers), another account pickable meanwhile.
type SwitchState = { kind: 'idle' } | { kind: 'switching' } | { kind: 'waiting'; to: AccountChoice } | { kind: 'failed'; message: string };

// The Simulation on real prices beside its lamp: its source and delay, or why its stream is cut.
function feedTitle(feed: MarketFeed): string {
  const held = t('Flux Alpaca (SIP différé de 15 min) : {streamed} valeurs en direct sur {limit}, {polled} relues chaque minute.', { streamed: feed.streamed, limit: feed.limit, polled: feed.polled });
  return feed.problem ? `${held}\n${feed.problem}` : held;
}

// The account the desk trades, picked as on TradingView's broker panel: IBKR's paper or live one, or the simulation, in
// one click; the live one opens its login window when IBKR has not let the trader in yet. The Simulation runs on its own
// prices or, with Alpaca's keys, on the real US ones.
export function AccountSwitcher({ mode, connected, feed }: { mode: AccountChoice; connected: boolean; feed?: MarketFeed | undefined }) {
  const [state, setState] = useState<SwitchState>({ kind: 'idle' });
  const [realPrices, setRealPrices] = useState(false);
  useEffect(() => void getJson<SessionState>(API.session).then((session) => setRealPrices(session.realPrices === true), () => undefined), []);
  const prices: SimPrices = feed ? 'alpaca' : 'simulated';
  // The live gateway waits for its IBKR login: its window comes up here, as a broker's login on TradingView.
  const [loggingIn, setLoggingIn] = useState(false);
  const fail = (failure: unknown) => setState({ kind: 'failed', message: errorText(failure) });

  const switchTo = (next: AccountChoice, nextPrices?: SimPrices) => {
    setState({ kind: 'switching' });
    postJson(API.accountSwitch, { mode: next, confirmLive: next === 'live', ...(nextPrices ? { prices: nextPrices } : {}) }).then(
      () => {
        setLoggingIn(false);
        setState({ kind: 'waiting', to: next });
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

  // A try sent before the trader chose to stay on paper went through: the desk goes back to paper, asking again while
  // the engine still swaps to the live account (it refuses a second switch until then, and restarts its server).
  async function backToPaper() {
    setState({ kind: 'switching' });
    for (let tries = 0; tries < BACK_TO_PAPER_TRIES; tries++) {
      await pause();
      const outcome = await postJson(API.accountSwitch, { mode: 'paper', confirmLive: false }).then(
        () => 'switched' as const,
        (failure: unknown) => (failure instanceof ApiError && !failure.body.busy ? failure : ('again' as const)),
      );
      if (outcome === 'switched') return setState({ kind: 'waiting', to: 'paper' });
      if (outcome !== 'again') return fail(outcome);
    }
    setState({ kind: 'failed', message: t(BACK_TO_PAPER_FAILED) });
  }

  const live = mode === 'live';
  const changing = state.kind === 'switching' || state.kind === 'waiting';
  useEffect(() => {
    if (changing || connected) return;
    const again = () => switchTo(mode);
    window.addEventListener(RECONNECT, again);
    return () => window.removeEventListener(RECONNECT, again);
  }, [changing, connected, mode]);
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

  useEffect(() => {
    if (!loggingIn) return;
    let busy = false;
    let declined = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      postJson(API.accountSwitch, { mode: 'live', confirmLive: true }).then(
        () => {
          clearInterval(timer);
          if (declined) return void backToPaper();
          setState({ kind: 'waiting', to: 'live' });
        },
        (failure: unknown) => {
          busy = false;
          if (declined) return;
          if (failure instanceof ApiError && failure.body.needsLogin) return setState({ kind: 'idle' });
          fail(failure);
        },
      );
    }, LOGIN_POLL_MS);
    return () => {
      declined = true;
      clearInterval(timer);
    };
  }, [loggingIn]);

  return (
    <div className="relative">
      <Menu
        id={MENU_ID}
        label={t('Changer de compte')}
        button={
          // The account as an annunciator: green for the paper one, red for the one that trades real money, amber while
          // it changes or has no IBKR session.
          <Annunciator
            lamp={changing || !connected || (feed && feed.state !== 'live') ? 'amber' : live ? 'red' : 'green'}
            title={!connected ? t('{account} : aucune session IBKR. Reconnecte-le depuis ce menu.', { account: MODE_COPY[mode].account }) : feed ? feedTitle(feed) : undefined}
          >
            {changing ? t('Changement…') : connected ? MODE_COPY[mode].account : t('Déconnecté')}
            {/* The source where the account says its mode: real prices, how late, and a cut stream. */}
            {!changing && feed && <span className="font-normal normal-case opacity-80">{feed.state === 'live' ? t('prix réels · différé 15 min') : t('prix réels · flux coupé')}</span>}
          </Annunciator>
        }
      >
        <div role="menu" aria-label={t('Comptes')} className="grid w-72">
          {ACCOUNT_CHOICES.filter((each) => each !== 'sim').map((each) => (
            <button
              key={each}
              type="button"
              role="menuitemradio"
              aria-checked={each === mode}
              popoverTarget={MENU_ID}
              popoverTargetAction="hide"
              // Disconnected, the account in use is picked again to reconnect it; while another one opens, to stay on it.
              disabled={(each === mode && connected && state.kind !== 'waiting') || state.kind === 'switching'}
              onClick={() => switchTo(each)}
              className={`${option} ${each === mode ? 'text-set' : 'text-ink-2'}`}
            >
              <span>{each === mode && !connected ? t('Reconnecter le {account}', { account: MODE_COPY[each].account.toLowerCase() }) : MODE_COPY[each].account}</span>
              <span className="shrink-0 text-2xs text-muted">{MODE_COPY[each].money}</span>
            </button>
          ))}
          {/* The Simulation twice: on its own prices, and on the real ones once Alpaca's keys are set. */}
          {SIM_PRICES.filter((each) => each === 'simulated' || realPrices || prices === each).map((each) => {
            const current = mode === 'sim' && prices === each;
            return (
              <button
                key={each}
                type="button"
                role="menuitemradio"
                aria-checked={current}
                popoverTarget={MENU_ID}
                popoverTargetAction="hide"
                disabled={(current && state.kind !== 'waiting') || state.kind === 'switching'}
                onClick={() => switchTo('sim', each)}
                className={`${option} ${current ? 'text-set' : 'text-ink-2'}`}
              >
                <span>{SIM_PRICES_COPY[each].label}</span>
                <span className="shrink-0 text-2xs text-muted">{SIM_PRICES_COPY[each].money}</span>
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
              {t('Se déconnecter')}
            </button>
          )}
        </div>
      </Menu>
      {/* Under the annunciator, over the page: a long message would push the bar about. */}
      {state.kind === 'failed' && (
        <div role="alert" className="absolute top-full right-0 z-30 mt-1 flex w-72 items-start gap-2 rounded-control border border-critical bg-panel p-2 text-2xs text-critical-ink shadow-pop">
          <span className="flex-1">{state.message}</span>
          <button type="button" aria-label={t('Fermer le message')} onClick={() => setState({ kind: 'idle' })} className="text-muted hover:text-ink">
            ✕
          </button>
        </div>
      )}
      <Dialog open={loggingIn} label={t('Connexion au compte réel')} onClose={() => setLoggingIn(false)} className="mt-[4vh] w-fit max-w-[calc(100vw-32px)]">
        <div className="grid gap-4 border-t-4 border-critical p-5">
          <h2 className="font-bold text-ink">{t('Connexion au compte réel')}</h2>
          <GatewayScreen
            className="h-[min(560px,70vh)]"
            aside={
              <>
                {changing && (
                  <p role="status" className="text-good-ink">
                    {t('Connecté : passage en réel…')}
                  </p>
                )}
                {state.kind === 'failed' && <p className="text-2xs text-critical-ink">{state.message}</p>}
                <p className="text-2xs text-muted">{t(IBKR_RESET_NOTE)}</p>
                <button type="button" onClick={() => setLoggingIn(false)} className="justify-self-start btn btn-ghost">
                  {t('Rester en démo')}
                </button>
              </>
            }
          />
        </div>
      </Dialog>
    </div>
  );
}
