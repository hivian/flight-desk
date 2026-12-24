import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { MODE_COPY } from '../../../shared/copy.ts';
import { ACCOUNT_CHOICES, type AccountChoice, type MarketFeed, type SessionState } from '../../../shared/schemas.ts';
import { ApiError, errorText, getJson, postJson } from '../api.ts';
import { useDataSources } from '../settings/DataSourcesForm.tsx';
import { DATA_SETTINGS_BLOCK, openSettings } from './open-settings.ts';
import { Annunciator } from './Brand.tsx';
import { usePhone } from './use-phone.ts';
import { GatewayScreen } from './GatewayScreen.tsx';
import { Cross, Dialog, Menu } from '../ui.tsx';
import { msg, t } from '../../../shared/i18n.ts';

const MENU_ID = 'account-menu';
const POLL_MS = 1000;
// While the login window is up, the switch is tried again at this pace: it goes through once IBKR lets the trader in.
const LOGIN_POLL_MS = 3000;
// How long the desk keeps asking to go back to paper while the engine still swaps to the live account.
const BACK_TO_PAPER_TRIES = 30;
const BACK_TO_PAPER_FAILED = msg('Le poste est passé sur le compte réel : repasse en démo depuis ce menu.');
// IBKR's daily reset of its European servers: a login during it fails, and a gateway restarted then stays stuck.
const IBKR_RESET_NOTE = msg('IBKR réinitialise ses serveurs chaque jour de 06:25 à 07:45. Aucune connexion ne passe pendant ce temps : attends la fin.');
const option = 'flex w-full items-baseline justify-between gap-4 rounded-control px-2 py-1.5 text-left hover:bg-raised';

const pause = () => new Promise((resolve) => setTimeout(resolve, POLL_MS));

// The account in use opened again from elsewhere on the page (the caution of a cut link), as its menu item does.
const RECONNECT = 'desk:reconnect';
export const reconnect = () => window.dispatchEvent(new Event(RECONNECT));

// switching: the request under way; waiting: the engine opening the account, which may take minutes (IBKR cut from its
// servers), another account pickable meanwhile.
type SwitchState = { kind: 'idle' } | { kind: 'switching' } | { kind: 'waiting'; to: AccountChoice } | { kind: 'failed'; message: string };

// The Simulation beside its lamp: its source and delay, or why its stream is cut.
function feedTitle(feed: MarketFeed): string {
  const held = t('Flux Alpaca (SIP, différé de 15 min) : {streamed} valeurs sur {limit} en continu, {polled} relues chaque minute.', { streamed: feed.streamed, limit: feed.limit, polled: feed.polled });
  return feed.problem ? `${held}\n${feed.problem}` : held;
}

// The account the desk trades, picked as on TradingView's broker panel: IBKR's paper or live one, or the Simulation, in
// one click; the live one opens its login window when IBKR has not let the trader in yet. The Simulation runs on the
// real US prices of Alpaca: without its keys, its entry leads to them. Mode null: no account open.
export function AccountSwitcher({ mode, connected, feed }: { mode: AccountChoice | null; connected: boolean; feed?: MarketFeed | undefined }) {
  const phone = usePhone();
  const [state, setState] = useState<SwitchState>({ kind: 'idle' });
  const alpacaKeys = useDataSources()?.news.configured ?? false;
  // The live gateway waits for its IBKR login: its window comes up here, as a broker's login on TradingView.
  const [loggingIn, setLoggingIn] = useState(false);
  const fail = (failure: unknown) => setState({ kind: 'failed', message: errorText(failure) });

  const switchTo = (next: AccountChoice) => {
    setState({ kind: 'switching' });
    postJson(API.accountSwitch, { mode: next, confirmLive: next === 'live' }).then(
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
    if (changing || connected || mode === null) return;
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
            title={mode === null ? t('Aucun compte ouvert : choisis-en un dans ce menu.') : !connected ? t('{account} : aucune session IBKR. Reconnecte-le depuis ce menu.', { account: MODE_COPY[mode].account }) : feed ? feedTitle(feed) : undefined}
          >
            {changing ? t('Changement…') : mode === null ? t('Aucun compte') : connected ? MODE_COPY[mode][phone ? 'lamp' : 'account'] : t('Déconnecté')}
            {/* The delay is told once, by the stock's quote tag; the account says only a cut stream. */}
            {!changing && feed && feed.state !== 'live' && <span className="font-normal normal-case opacity-80">{t('flux coupé')}</span>}
          </Annunciator>
        }
      >
        <div role="menu" aria-label={t('Comptes')} className="grid w-72">
          {ACCOUNT_CHOICES.map((each) => {
            // The Simulation without Alpaca's keys: its entry leads to them, in Réglages › Données.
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
                <span>{each === mode && !connected ? t('Reconnecter le {account}', { account: MODE_COPY[each].account.toLowerCase() }) : MODE_COPY[each].account}</span>
                <span className="shrink-0 text-2xs text-muted">{needsKeys ? t('clés Alpaca gratuites requises') : MODE_COPY[each].money}</span>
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
            <Cross />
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
