import { LOGIN_SILENCE_MS } from '../../shared/api.ts';
import { messageOf } from '../../shared/errors.ts';
import type { AccountChoice, LiveOutage } from '../../shared/schemas.ts';
import { MODE_COPY } from '../../shared/copy.ts';
import { MINUTE_MS } from '../../shared/time.ts';
import { createOutageClock } from './live-outage.ts';

// The account a desk can be opened on but whose broker waits for the trader's own login (the live gateway, logged in
// by hand): the page shows the login window rather than the message alone.
export class NeedsLogin extends Error {}

// An account opened and serving: `stop` closes it all, `dropBroker` only its broker connection and what needs it;
// `connected` says whether its broker answers. Mode null: the desk serving its page with no account open.
export type Running = { mode: AccountChoice | null; stop: () => Promise<void>; dropBroker: () => void; connected: () => boolean };

type Deps<P extends { mode: AccountChoice }> = {
  // Opens an account's database and broker connection, checked; `discard` closes them when the account never starts, and
  // `signal` a connection given up while it opens.
  prepare: (mode: AccountChoice, signal: AbortSignal) => Promise<P>;
  start: (prepared: P) => Promise<Running>;
  // The page served with no account open, when none opens at the start.
  idle: () => Promise<Running>;
  discard: (prepared: P) => void;
  // Whether the broker of an account opened and not started yet still answers.
  connected: (prepared: P) => boolean;
  // Closes the IBKR session of an account's gateway (the Simulation has none); null in tests without IBKR. `signal`: no
  // longer waited for, it closes nothing more.
  closeSession: ((mode: AccountChoice, signal?: AbortSignal) => Promise<void>) | null;
  // Whether IBKR answers on the live account, asked while another one stands in for it.
  liveAnswers: () => Promise<boolean>;
  now: () => number;
  remember: (mode: AccountChoice) => void;
  // Time for the answer to a switch request to leave before the server it came through closes.
  swapDelayMs: number;
  // How long a switch request, and the start, wait for the account to open. IBKR cut from its servers, a connection
  // takes minutes (each stock of the lists waits for its answer): the request answers "switching" and the page waits
  // on the session state (Cloudflare cut it after 100 s, a 524); the start tries the next account instead.
  answerWithinMs: number;
  // How long the start waits for the account chosen, longer than for the next ones: the desk that comes back on another
  // account has to be switched by hand.
  chosenWithinMs: number;
  log: (failure: unknown, message: string) => void;
};

export type SwitchResult = { error: string; needsLogin?: boolean } | { switching: AccountChoice };
// ready: IBKR let the trader in and the live account is open, kept aside for its login window's yes; false, still opening
// or, in use already, cut from IBKR.
export type LoginResult = { error: string; needsLogin?: boolean } | { ready: boolean };
export type LogoutResult = { error: string } | { loggedOut: AccountChoice };
// The account being opened, until it serves; why the last one picked did not open.
export type SwitchState = { switching: AccountChoice | null; failure: string | null };

const SWITCHING = 'Account switch already under way.';
const NO_SESSION = 'No IBKR session to close.';
const GIVEN_UP = 'Live account login given up.';
const CLOSING = 'The previous live session is still closing: wait a moment before logging in.';
// The live gateway restarts in seconds: past this, Docker does not answer, and the live account opens as it can.
const CLOSE_WITHIN_MS = MINUTE_MS;
// How often the live account is asked whether it is back, while another one stands in for it.
const ASK_LIVE_MS = MINUTE_MS;
const PAPER_CUT_TOO = 'The paper account is cut off from IBKR too.';

// At start, the accounts tried in turn: the one chosen, paper, then the Simulation (which needs Alpaca's keys). None
// opening, the desk serves its page with no account, for the trader to open one.
const START_ORDER: Record<AccountChoice, AccountChoice[]> = { live: ['live', 'paper', 'sim'], paper: ['paper', 'sim'], sim: ['sim', 'paper'] };

// What the live account answered last, while another one stands in for it; `asking`: the question under way.
const neverAsked = (): { back: boolean; asking: Promise<boolean> | null; askedAt: number } => ({ back: false, asking: null, askedAt: Number.NEGATIVE_INFINITY });
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const failureOf = (failure: unknown) => ({ error: messageOf(failure), ...(failure instanceof NeedsLogin ? { needsLogin: true } : {}) });

// The one account the desk trades at a time. The target account is opened and checked first; the current one closes
// only once it is, so a failed switch leaves the desk where it was. A logout closes the IBKR session and leaves the desk
// on the account without broker until an account is picked again. The desk is never left with no account to pick:
// another one can be picked while one opens, and a start where none opens serves the page all the same.
export function createAccountSession<P extends { mode: AccountChoice }>(deps: Deps<P>) {
  let running: Running | null = null;
  let loggedOut = false;
  // The account picked, from the pick to the end of its swap: what opens is handed to it, or closed if the trader has
  // since picked another. `standIn`: nobody picked it, it opens in the place of the live account cut off.
  let wanted: { mode: AccountChoice; take: (prepared: P) => void; standIn?: true } | null = null;
  let swapping = false;
  let failure: string | null = null;
  // The live account's login windows open, one a page, each until it closes or falls silent.
  const windows = new Map<string, NodeJS.Timeout>();
  // The live account open behind them, kept aside: it takes the desk's place on a window's yes alone (switchTo).
  let aside: P | null = null;
  // The live session closing with the last of these windows: until then its gateway takes no new connection.
  let closing: Promise<void> | null = null;
  // One connection under way per account: a second one with the same client id is refused by the gateway, so an
  // account picked again while it opens waits for the one under way.
  const opening = new Map<AccountChoice, { arrival: Promise<void>; given: AbortController }>();
  // The trader's own account, whatever stands in for it.
  let chosen: AccountChoice | null = null;
  // Logged out by the trader, the live account is left as it is: nothing takes its place.
  let leftByTrader = false;
  const clock = createOutageClock();
  let live = neverAsked();
  let paperAt: number | null | undefined;
  // The account whose server answers, from before it is done starting: a page reads it in between.
  let serving: AccountChoice | null = null;
  // The trader's last click, until the account it asked for opens (`wanted`): a session may close meanwhile, or the live
  // account be asked whether it is back. Nothing moves under it, and a click before it goes no further.
  let click: object | null = null;
  const watchers = new Set<() => void>();
  let told = '{}';

  const standingIn = () => chosen === 'live' && serving !== null && serving !== 'live';
  const outage = (): LiveOutage => (standingIn() ? { standIn: live.back ? 'back' : 'cut' } : paperAt === undefined ? {} : { paperAt });
  function tell(): void {
    const now = JSON.stringify(outage());
    if (now === told) return;
    told = now;
    for (const watcher of watchers) watcher();
  }

  async function begin(prepared: P): Promise<void> {
    serving = prepared.mode;
    loggedOut = false;
    leftByTrader = false;
    paperAt = undefined;
    clock.reset();
    live = neverAsked();
    running = await start(prepared);
  }

  async function clicked<T>(act: (last: () => boolean) => Promise<T>): Promise<T> {
    const mine = {};
    click = mine;
    if (wanted?.standIn) wanted = null;
    try {
      return await act(() => click === mine && !swapping);
    } finally {
      if (click === mine) click = null;
    }
  }

  // The trader's choice, kept for the next start; a start that fell back to paper keeps the live one chosen.
  function remember(mode: AccountChoice): void {
    chosen = mode;
    try {
      deps.remember(mode);
    } catch (failure) {
      deps.log(failure, 'Account choice not saved: the next start will take the previous one');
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
    if (under) return under.arrival;
    // Given up (giveUpLive), it is nobody's any more, whoever asks for the account since.
    const given = new AbortController();
    const arrival = deps.prepare(mode, given.signal).then(
      (prepared) => {
        if (given.signal.aborted) deps.discard(prepared);
        else if (wanted?.mode === mode) wanted.take(prepared);
        else if (mode === 'live' && windows.size > 0) aside = prepared;
        else deps.discard(prepared);
      },
      (cause: unknown) => {
        if (!given.signal.aborted && wanted?.mode === mode) {
          if (!wanted.standIn) failure = messageOf(cause);
          wanted = null;
        }
        throw cause;
      },
    );
    opening.set(mode, { arrival, given });
    void arrival.catch(() => undefined).finally(() => {
      if (opening.get(mode)?.given === given) opening.delete(mode);
    });
    return arrival;
  }

  // The swap itself, after the answer left. Should the new account fail to start, the desk falls back to paper rather
  // than staying without a server, then to the Simulation, then to no account. `standIn`: the paper account takes the
  // place of the live one cut off, which stays the trader's choice, its session open for it to come back by itself.
  async function swap(prepared: P, standIn = false): Promise<void> {
    const leavesLive = !standIn && prepared.mode !== 'live' && (running?.mode === 'live' || standingIn());
    const before = chosen;
    try {
      await running?.stop().catch((failure: unknown) => deps.log(failure, 'Previous account not closed cleanly'));
      running = null;
      // Leaving the live account for another closes its gateway's session too: IBKR serves market data to one session
      // of a login at a time, and the paper account would get none while the live gateway stays logged in.
      if (leavesLive && deps.closeSession) {
        await deps.closeSession('live').catch((failure: unknown) => deps.log(failure, 'Live account session not closed: the paper account may be refused quotes'));
      }
      if (!standIn) chosen = prepared.mode;
      await begin(prepared).then(
        () => {
          if (!standIn) remember(prepared.mode);
        },
        async (cause: unknown) => {
          deps.log(cause, `Account ${prepared.mode} not opened: the desk goes back to the paper account`);
          failure = messageOf(cause);
          chosen = before;
          await openFirst('paper');
        },
      );
    } finally {
      swapping = false;
      wanted = null;
      tell();
    }
  }

  // At start: the account asked for, given chosenWithinMs, then the others in START_ORDER, answerWithinMs each. None
  // opening, the page alone, saying why. What opens too late is closed on arrival, unless the trader has picked it
  // meanwhile.
  async function openFirst(asked: AccountChoice): Promise<void> {
    const causes: string[] = [];
    for (const mode of START_ORDER[asked]) {
      const within = mode === asked ? deps.chosenWithinMs : deps.answerWithinMs;
      const prepared = await new Promise<P | null>((resolve) => {
        let settled = false;
        const settle = (value: P | null, cause?: unknown) => {
          if (settled) {
            if (value) deps.discard(value);
            return;
          }
          settled = true;
          if (!value) {
            deps.log(cause, `Account ${mode} not opened at start`);
            causes.push(`${MODE_COPY[mode].account}: ${messageOf(cause)}`);
          }
          resolve(value);
        };
        wanted = { mode, take: settle };
        prepareOnce(mode).catch((cause: unknown) => settle(null, cause));
        void delay(within).then(() => settle(null, new Error(`no answer in ${within / 1000} s`)));
      });
      wanted = null;
      if (prepared) return begin(prepared);
    }
    failure = causes.join('\n');
    serving = null;
    running = await deps.idle();
  }

  async function open(asked: AccountChoice): Promise<void> {
    chosen = asked;
    await openFirst(asked);
    tell();
  }

  // Looked at every few seconds. The live account cut off for a while, the paper one opens in its place; the trader alone
  // goes back, told when the live one answers again.
  function watchLive(): void {
    if (swapping) return;
    if (running?.mode === 'live') watchCut(running);
    else if (standingIn() && !click && !wanted && !closing && windows.size === 0 && deps.now() - live.askedAt >= ASK_LIVE_MS) void askLiveBack();
    tell();
  }

  function watchCut(current: Running): void {
    // The trader is at it, logging in or opening another account: nothing moves under them.
    if (leftByTrader || windows.size > 0 || closing || click || (wanted && !wanted.standIn)) {
      clock.reset();
      paperAt = undefined;
      return;
    }
    const due = clock.look(deps.now(), answers(current));
    if (due === null) {
      if (wanted?.standIn) wanted = null;
      paperAt = undefined;
    } else if (wanted) paperAt = null;
    else if (deps.now() < due) paperAt = due;
    else {
      paperAt = null;
      openPaper();
    }
  }

  const answers = (current: Running) => !loggedOut && current.connected();

  function openPaper(): void {
    const failed = (cause: unknown) => {
      deps.log(cause, 'Live account cut off, and the paper account does not open in its place');
      clock.again(deps.now());
    };
    wanted = {
      mode: 'paper',
      standIn: true,
      take: (prepared) => {
        const usable = deps.connected(prepared);
        if (usable && running && !answers(running)) {
          swapping = true;
          void swap(prepared, true);
          return;
        }
        wanted = null;
        deps.discard(prepared);
        if (!usable) failed(new Error(PAPER_CUT_TOO));
      },
    };
    prepareOnce('paper').catch(failed);
  }

  // One question at a time: the gateway refuses a second connection with the same client id.
  function askLiveBack(): Promise<boolean> {
    if (live.asking) return live.asking;
    const asked = live;
    asked.askedAt = deps.now();
    asked.asking = deps.liveAnswers().catch(() => false).then((back) => {
      asked.asking = null;
      asked.back = back;
      // Nothing to tell when it was opened or left since: `live` is another one.
      tell();
      return back;
    });
    return asked.asking;
  }

  // stay: the account standing in for the live one is the trader's from here on, cut off or not; without it, picking it
  // again (to reconnect it) leaves it standing in.
  async function switchTo(mode: AccountChoice, stay = false): Promise<SwitchResult> {
    if (swapping) return { error: SWITCHING };
    if (stay && standingIn() && running?.mode === mode) {
      click = null;
      wanted = null;
      failure = null;
      remember(mode);
      if (deps.closeSession) closeLive(deps.closeSession);
      tell();
      return { switching: mode };
    }
    if (wanted?.mode === mode && !wanted.standIn) {
      click = null;
      return { switching: mode };
    }
    if (mode === 'live' && closing) return failureOf(new NeedsLogin(CLOSING));
    return clicked((last) => pick(mode, last));
  }

  async function pick(mode: AccountChoice, last: () => boolean): Promise<SwitchResult> {
    const standIn = standingIn() && running?.mode === mode;
    if (running?.mode === mode && !loggedOut) {
      // Back to the account in use: what opens for another one is closed on arrival.
      if (running.connected()) {
        wanted = null;
        return { switching: mode };
      }
      // Cut off from IBKR, as a gateway stuck after a failed daily restart: its session is closed as on a logout, for
      // Docker to start it again at its login window, and the switch goes on as after one. Without a session to close
      // (the Simulation), the account is opened anew.
      if (deps.closeSession && mode !== 'sim') {
        const closed = await closeCurrent();
        if ('error' in closed) return closed;
        if (!last()) return { error: SWITCHING };
      }
    }
    // The same when another account stands in for the live one, still cut off when asked once more; not while the trader
    // logs in, on this page or another, nor while it opens.
    const mendsLive = () => mode === 'live' && standingIn() && !live.back && windows.size === 0 && !opening.has('live');
    if (deps.closeSession && mendsLive()) {
      wanted = null;
      await askLiveBack();
      if (!last()) return { error: SWITCHING };
      if (mendsLive()) {
        closeLive(deps.closeSession);
        await closing;
        if (!last()) return { error: SWITCHING };
      }
    }
    failure = null;
    wanted = {
      mode,
      take: (prepared) => {
        swapping = true;
        setTimeout(() => void swap(prepared, standIn), deps.swapDelayMs);
      },
    };
    if (mode === 'live') {
      const prepared = stillAside();
      aside = null;
      forgetWindows();
      if (prepared) {
        wanted.take(prepared);
        return { switching: mode };
      }
    }
    const answer = prepareOnce(mode).then(() => ({ switching: mode }), failureOf);
    return Promise.race([answer, delay(deps.answerWithinMs).then(() => ({ switching: mode }))]);
  }

  const liveInUse = () => running?.mode === 'live' && !loggedOut;

  // The account kept aside, unless its gateway has gone since it was ready (restarted, cut off).
  function stillAside(): P | null {
    if (aside && !deps.connected(aside)) dropAside();
    return aside;
  }

  function dropAside(): void {
    if (aside) deps.discard(aside);
    aside = null;
  }

  function forgetWindows(): void {
    for (const silence of windows.values()) clearTimeout(silence);
    windows.clear();
  }

  // Asked by the live account's login window (`window`, one a page) for as long as it is open. It opens nothing: the
  // account is kept aside, ready, until the window, still there, asks for the switch itself.
  async function askLive(window: string): Promise<LoginResult> {
    if (swapping) return { error: SWITCHING };
    // Picked meanwhile on another page. Cut from IBKR, it is waited for: asked for now, it would be closed to be opened
    // again (switchTo).
    if (wanted?.mode === 'live') return { ready: true };
    if (liveInUse()) return { ready: running?.connected() ?? false };
    clearTimeout(windows.get(window));
    windows.set(window, setTimeout(() => giveUpLive(window), LOGIN_SILENCE_MS).unref());
    // Said in the window: what the trader types in it now goes with the gateway.
    if (closing) return { error: CLOSING };
    if (stillAside()) return { ready: true };
    const answer = prepareOnce('live').then(() => ({ ready: true }), failureOf);
    return Promise.race([answer, delay(deps.answerWithinMs).then(() => ({ ready: false }))]);
  }

  // A login window closed, or gone silent: with the last one, what they waited for closes, and the session IBKR let in
  // too, as when the desk leaves the live account (swap); never the one of a live account the desk is on.
  function giveUpLive(window: string): void {
    clearTimeout(windows.get(window));
    if (!windows.delete(window) || windows.size > 0) return;
    dropAside();
    opening.get('live')?.given.abort(new Error(GIVEN_UP));
    opening.delete('live');
    if (deps.closeSession && !liveInUse()) closeLive(deps.closeSession);
  }

  // One close at a time: the trader may have logged in again during the one before.
  function closeLive(closeSession: NonNullable<Deps<P>['closeSession']>): void {
    const late = new AbortController();
    const outOfTime = () => delay(CLOSE_WITHIN_MS).then(() => {
      late.abort();
      throw new Error(`no answer in ${CLOSE_WITHIN_MS / 1000} s`);
    });
    const closed = (closing ?? Promise.resolve())
      .then(() => Promise.race([closeSession('live', late.signal), outOfTime()]))
      .catch((failure: unknown) => deps.log(failure, 'Live account session not closed: the paper account may be refused quotes'))
      .then(() => {
        if (closing === closed) closing = null;
      });
    closing = closed;
  }

  const logout = (): Promise<LogoutResult> =>
    clicked(async () => {
      const result = await closeCurrent();
      if ('loggedOut' in result) leftByTrader = true;
      return result;
    });

  async function closeCurrent(): Promise<LogoutResult> {
    const current = running;
    if (!deps.closeSession || !current?.mode || loggedOut || swapping) return { error: NO_SESSION };
    try {
      await deps.closeSession(current.mode);
    } catch (failure) {
      return { error: messageOf(failure) };
    }
    // Another account has taken its place meanwhile: that one is not logged out.
    if (swapping || running !== current) return { error: SWITCHING };
    current.dropBroker();
    loggedOut = true;
    return { loggedOut: current.mode };
  }

  // The process stopping: what runs is stopped as before a swap; the broker's session is left as it is, for the next
  // start to find it.
  async function close(): Promise<void> {
    wanted = null;
    forgetWindows();
    dropAside();
    const current = running;
    running = null;
    await current?.stop();
  }

  const state = (): SwitchState => ({ switching: wanted && !wanted.standIn ? wanted.mode : null, failure });

  function onOutage(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => void watchers.delete(watcher);
  }

  return { open, switchTo, askLive, giveUpLive, logout, close, state, watchLive, outage, onOutage, mode: () => running?.mode ?? null, loggedOut: () => loggedOut };
}
