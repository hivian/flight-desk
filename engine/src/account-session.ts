import { messageOf } from '../../shared/errors.ts';
import type { AccountChoice } from '../../shared/schemas.ts';
import { msg, t } from '../../shared/i18n.ts';

// The account a desk can be opened on but whose broker waits for the trader's own login (the live gateway, logged in
// by hand): the page shows the login window rather than the message alone.
export class NeedsLogin extends Error {}

// An account opened and serving: `stop` closes it all, `dropBroker` only its broker connection and what needs it;
// `connected` says whether its broker answers.
export type Running = { mode: AccountChoice; stop: () => Promise<void>; dropBroker: () => void; connected: () => boolean };

type Deps<P extends { mode: AccountChoice }> = {
  // Opens an account's database and broker connection, checked; `discard` closes them when the account never starts.
  prepare: (mode: AccountChoice) => Promise<P>;
  start: (prepared: P) => Promise<Running>;
  discard: (prepared: P) => void;
  // Closes the IBKR session of an account's gateway; null when the broker has none to close (the simulated one).
  closeSession: ((mode: AccountChoice) => Promise<void>) | null;
  remember: (mode: AccountChoice) => void;
  // Time for the answer to a switch request to leave before the server it came through closes.
  swapDelayMs: number;
  // How long a switch request, and the start, wait for the account to open. IBKR cut from its servers, a connection
  // takes minutes (each stock of the lists waits for its answer): the request answers « switching » and the page waits
  // on the session state (Cloudflare cut it after 100 s, a 524); the start opens the simulation instead.
  answerWithinMs: number;
  log: (failure: unknown, message: string) => void;
};

export type SwitchResult = { error: string; needsLogin?: boolean; busy?: boolean } | { switching: AccountChoice };
export type LogoutResult = { error: string } | { loggedOut: AccountChoice };
// The account being opened, until it serves; why the last one picked did not open.
export type SwitchState = { switching: AccountChoice | null; failure: string | null };

const SWITCHING = msg('Changement de compte déjà en cours.');
const NO_SESSION = msg('Aucune session IBKR à fermer.');

// At start, the accounts tried in turn before the simulation, which needs no broker and always opens.
const START_ORDER: Record<AccountChoice, AccountChoice[]> = { live: ['live', 'paper'], paper: ['paper'], sim: [] };

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const failureOf = (failure: unknown) => ({ error: messageOf(failure), ...(failure instanceof NeedsLogin ? { needsLogin: true } : {}) });

// The one account the desk trades at a time. The target account is opened and checked first; the current one closes
// only once it is, so a failed switch leaves the desk where it was. A logout closes the IBKR session and leaves the desk
// on the account without broker until an account is picked again. The desk is never left with no account to pick:
// another one can be picked while one opens, and the start falls back to the simulation.
export function createAccountSession<P extends { mode: AccountChoice }>(deps: Deps<P>) {
  let running: Running | null = null;
  let loggedOut = false;
  // The account picked, from the pick to the end of its swap: what opens is handed to it, or closed if the trader has
  // since picked another.
  let wanted: { mode: AccountChoice; take: (prepared: P) => void } | null = null;
  let swapping = false;
  let failure: string | null = null;
  // One connection under way per account: a second one with the same client id is refused by the gateway, so an
  // account picked again while it opens waits for the one under way.
  const opening = new Map<AccountChoice, Promise<void>>();

  async function begin(prepared: P): Promise<void> {
    running = await start(prepared);
    loggedOut = false;
  }

  // The trader's choice, kept for the next start; a start that fell back to paper keeps the live one chosen.
  function remember(mode: AccountChoice): void {
    try {
      deps.remember(mode);
    } catch (failure) {
      deps.log(failure, 'Choix du compte non enregistré : le prochain démarrage reprendra le précédent');
    }
  }

  async function start(prepared: P): Promise<Running> {
    try {
      return await deps.start(prepared);
    } catch (failure) {
      deps.discard(prepared);
      throw failure;
    }
  }

  function prepareOnce(mode: AccountChoice): Promise<void> {
    const under = opening.get(mode);
    if (under) return under;
    const arrival = deps.prepare(mode).then(
      (prepared) => (wanted?.mode === mode ? wanted.take(prepared) : deps.discard(prepared)),
      (cause: unknown) => {
        if (wanted?.mode === mode) {
          wanted = null;
          failure = messageOf(cause);
        }
        throw cause;
      },
    );
    opening.set(mode, arrival);
    void arrival.catch(() => undefined).finally(() => opening.delete(mode));
    return arrival;
  }

  // The swap itself, after the answer left. Should the new account fail to start, the desk falls back to paper rather
  // than staying without a server, and to the simulation if paper does not open either.
  async function swap(prepared: P): Promise<void> {
    const previous = running?.mode ?? null;
    try {
      await running?.stop().catch((failure: unknown) => deps.log(failure, 'Compte précédent mal fermé'));
      running = null;
      // Leaving the live account for another closes its gateway's session too: IBKR serves market data to one session
      // of a login at a time, and the paper account would get none while the live gateway stays logged in.
      if (previous === 'live' && prepared.mode !== 'live' && deps.closeSession) {
        await deps.closeSession('live').catch((failure: unknown) => deps.log(failure, 'Session du compte réel non fermée : les cotations du compte démo peuvent être refusées'));
      }
      await begin(prepared).then(
        () => remember(prepared.mode),
        async (cause: unknown) => {
          deps.log(cause, `Compte ${prepared.mode} non ouvert : le poste repasse sur le compte démo`);
          failure = messageOf(cause);
          await open('paper');
        },
      );
    } finally {
      swapping = false;
      wanted = null;
    }
  }

  // At start: the account asked for, the paper one if that one does not open, the simulation if paper does not either,
  // or not within answerWithinMs. What opens too late is closed on arrival, unless the trader has picked it meanwhile.
  async function open(asked: AccountChoice): Promise<void> {
    for (const mode of START_ORDER[asked]) {
      const prepared = await new Promise<P | null>((resolve) => {
        let settled = false;
        const settle = (value: P | null, cause?: unknown) => {
          if (settled) {
            if (value) deps.discard(value);
            return;
          }
          settled = true;
          if (!value) deps.log(cause, `Compte ${mode} non ouvert au démarrage`);
          resolve(value);
        };
        wanted = { mode, take: settle };
        prepareOnce(mode).catch((cause: unknown) => settle(null, cause));
        void delay(deps.answerWithinMs).then(() => settle(null, new Error(`pas de réponse en ${deps.answerWithinMs / 1000} s`)));
      });
      wanted = null;
      if (prepared) return begin(prepared);
    }
    await begin(await deps.prepare('sim'));
  }

  // again: the account in use opened anew all the same (the Simulation on other prices).
  async function switchTo(mode: AccountChoice, again = false): Promise<SwitchResult> {
    if (swapping) return { error: t(SWITCHING), busy: true };
    if (wanted?.mode === mode && !again) return { switching: mode };
    if (running?.mode === mode && !loggedOut && !again) {
      // Back to the account in use: what opens for another one is closed on arrival.
      if (running.connected()) {
        wanted = null;
        return { switching: mode };
      }
      // Cut off from IBKR, as a gateway stuck after a failed daily restart: its session is closed as on a logout, for
      // Docker to start it again at its login window, and the switch goes on as after one. Without a session to close
      // (the simulated broker), the account is opened anew.
      if (deps.closeSession) {
        const closed = await logout();
        if ('error' in closed) return closed;
      }
    }
    failure = null;
    wanted = {
      mode,
      take: (prepared) => {
        swapping = true;
        setTimeout(() => void swap(prepared), deps.swapDelayMs);
      },
    };
    const answer = prepareOnce(mode).then(() => ({ switching: mode }), failureOf);
    return Promise.race([answer, delay(deps.answerWithinMs).then(() => ({ switching: mode }))]);
  }

  async function logout(): Promise<LogoutResult> {
    const current = running;
    if (!deps.closeSession || !current || loggedOut || swapping) return { error: t(NO_SESSION) };
    try {
      await deps.closeSession(current.mode);
    } catch (failure) {
      return { error: messageOf(failure) };
    }
    current.dropBroker();
    loggedOut = true;
    return { loggedOut: current.mode };
  }

  // The process stopping: what runs is stopped as before a swap; the broker's session is left as it is, for the next
  // start to find it.
  async function close(): Promise<void> {
    wanted = null;
    const current = running;
    running = null;
    await current?.stop();
  }

  const state = (): SwitchState => ({ switching: wanted?.mode ?? null, failure });

  return { open, switchTo, logout, close, state, mode: () => running?.mode ?? null, loggedOut: () => loggedOut };
}
