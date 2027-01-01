import type { LoginState } from '../../../shared/schemas.ts';
import { deskTimeZone, MINUTE_MS, zonedParts, zonedTime } from '../../../shared/time.ts';

// The live gateway on its way out needs a live connection to IBKR to close its API: without one it hangs on
// "Shutdown API…" for good, and nothing restarts it (no healthcheck on purpose: a restart logs the live gateway out).
// Two ways there: its daily restart (IBC's AUTO_RESTART_TIME) started while it was still re-authenticating after IBKR's
// reset of its European servers, and a close (the STOP the desk sends on a logout, or when the live account is picked
// again) while the gateway had lost IBKR's servers (23 Nov. 2026, 08:40). The container's log, as IBC writes it, tells
// a "Restart in progress" or "Shutdown progress" dialog opened and no gateway window since: the container is
// restarted, back on its login window, and the trader told.
const STUCK_AFTER_MS = 5 * MINUTE_MS;
// Picked by the trader while it hangs so, the gateway is restarted at once, for the window the page opens to be its
// login window: a restart or a close still going after this long will not come back.
export const HUNG_WHEN_PICKED_MS = 30_000;
// IBKR's daily reset of its European servers, in minutes of their clock (CET, whatever the desk's zone): a gateway
// restarted then cannot log in and hangs again. The watchdog waits for its end.
const IBKR_RESET = { from: 6 * 60 + 25, to: 7 * 60 + 45, zone: 'Europe/Paris' };
// When the reset under way at `at` ends; null outside it.
export function ibkrResetEnd(at: number): number | null {
  const { hour, minute } = zonedParts(at, IBKR_RESET.zone);
  const clock = hour * 60 + minute;
  return clock >= IBKR_RESET.from && clock < IBKR_RESET.to ? at - (at % MINUTE_MS) + (IBKR_RESET.to - clock) * MINUTE_MS : null;
}
// The hour of log the watchdog reads: a stuck restart is seen within it, a restart of the day before is not.
export const LOG_SPAN = '1h';
const STAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}):\d{3} IBC: /;
const RESTART_OPENED = /IBC: detected dialog entitled: (?:Restart in progress|Shutdown progress); event=Opened/;
// A gateway window after the restart: the login window, the second factor, or the gateway itself.
const WINDOW_BACK = /IBC: detected (?:frame|dialog) entitled: (?:IBKR Gateway|IB Gateway|Login|Second Factor Authentication)/;

// IBC stamps its lines in the container's clock: the desk's zone, the composes giving the gateways the same TZ.
const stampOf = (line: string): number | null => {
  const m = STAMP.exec(line);
  return m ? zonedTime(deskTimeZone, Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) : null;
};

// When the restart the log shows stuck opened: `after` ago or more (five minutes by default), with no gateway window
// since (a restart that goes through shows its window within seconds). Null otherwise.
export function stuckRestart(log: string, now: number, after = STUCK_AFTER_MS): number | null {
  let opened: number | null = null;
  for (const line of log.split('\n')) {
    if (RESTART_OPENED.test(line)) opened = stampOf(line);
    else if (opened !== null && WINDOW_BACK.test(line)) opened = null;
  }
  return opened !== null && now - opened >= after ? opened : null;
}

// IBC's login states in the log: its login window opened with nobody logged in, a login completed.
const LOGIN_WINDOW = /IBC: Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT/;
const LOGGED_IN = /IBC: Login has completed/;
// A login sent to IBKR; then its second factor, a window that takes a code and that an approval in IBKR Mobile closes by
// itself some seconds later.
const LOGGING_IN = /IBC: detected (?:frame|dialog) entitled: .*Authenticating.*; event=Opened/;
const CODE_ASKED = /IBC: detected dialog entitled: Second Factor Authentication; event=(?:Opened|Activated)/;
const CODE_ANSWERED = /IBC: detected dialog entitled: Second Factor Authentication; event=Closed/;
// IBC giving the login up, a minute after a second factor IBKR did not take: it restarts the gateway.
const GIVEN_UP = /IBC: IBC closing because login has not completed/;

// IBKR's answer to a login, once IBC gave it: taken, or, in the window IB Gateway then opens, refused or held by the
// user's session elsewhere (IBKR takes one a user). The last one its log tells, null since the gateway started again.
const REFUSED = /IBC: detected (?:dialog|frame) entitled: .*(?:Login failed|Unrecognized Username or Password|Too many failed login attempts)/i;
const IN_USE = /IBC: detected (?:dialog|frame) entitled: Existing session detected/i;
// IB Gateway's own message window, "Connection to server failed": a wrong password as much as IBKR's maintenance, the log
// having its title alone. Once logged in, it says other things.
const NOT_TAKEN = /IBC: detected dialog entitled: Gateway; event=Opened/;
// Either of these windows closed: what is under it takes the keys again.
const MESSAGE_GONE = /IBC: detected (?:dialog|frame) entitled: (?:Gateway|.*(?:Login failed|Unrecognized Username or Password|Too many failed login attempts).*); event=(?:Deactivated|Closed)/i;
const STARTED = /IBC: Starting Gateway/;

// The lines that tell a step by themselves, whatever came before; every line that tells of a login, and the date and time
// each starts with.
const TELLING = [STARTED, RESTART_OPENED, LOGIN_WINDOW, LOGGED_IN, CODE_ASKED];
const LOGIN_LINES = [...TELLING, LOGGING_IN, CODE_ANSWERED, GIVEN_UP, REFUSED, NOT_TAKEN, MESSAGE_GONE];
const MARK_LENGTH = '2026-12-28 09:36:44:230'.length;

// What the gateway's window waits for, as the last lines of its log on a login tell; null when they do not, never a
// guess: a username typed where a code is waited for is a login refused (28 Dec. 2026).
export function loginState(log: string): LoginState {
  let step: LoginState['step'] = null;
  let mark = '';
  // Whether this login has come to its second factor. Refused before it, the login window is still there; after it, IBC
  // restarts the gateway.
  let factor = false;
  const after = (line: string): LoginState['step'] => {
    if (STARTED.test(line)) return step === 'refused' || step === 'restarting' ? step : 'starting';
    if (RESTART_OPENED.test(line)) return 'restarting';
    if (LOGIN_WINDOW.test(line)) return 'login';
    if (LOGGED_IN.test(line)) return 'in';
    if (CODE_ASKED.test(line)) return 'code';
    if (step === null || step === 'in' || step === 'starting' || step === 'restarting') return step;
    if (GIVEN_UP.test(line)) return 'refused';
    if ((step === 'login' || step === 'message') && LOGGING_IN.test(line)) return 'checking';
    if (step === 'code' && CODE_ANSWERED.test(line)) return 'checking';
    if (MESSAGE_GONE.test(line)) return step === 'message' ? 'login' : step;
    if (!REFUSED.test(line) && !NOT_TAKEN.test(line)) return step;
    // Over the code's window, IB Gateway's message takes the keys.
    if (step === 'code') return null;
    return factor ? 'refused' : 'message';
  };
  for (const line of log.split('\n')) {
    if (!LOGIN_LINES.some((each) => each.test(line))) continue;
    step = after(line);
    mark = line.slice(0, MARK_LENGTH);
    if (step === 'login') factor = false;
    else if (step === 'code') factor = true;
  }
  return { step, mark };
}

// Its log read: the last day of it, a gateway logged in restarting every day, or all of it when that day tells no step by
// itself, the gateway left at its login window for longer.
// ponytail: all of it is read again at each question then, 40 ms of the engine's time for 4 MB (three weeks); keep the
// answer until the last day shows a new line of a login, if that is ever felt.
export async function readLoginState(docker: Deps['docker'], container: string): Promise<LoginState> {
  const recent = await docker('logs', '--since', '24h', container);
  return loginState(TELLING.some((line) => line.test(recent)) ? recent : await docker('logs', container));
}

// Whether the gateway stands at its login window, nobody logged in nor logging in, or is on its way to it. A gateway there
// has no session to close, and closed it would only restart. No state in the log: taken as logged in.
export function atLoginWindow(log: string): boolean {
  const { step } = loginState(log);
  return step === 'login' || step === 'message' || step === 'refused' || step === 'starting';
}

export function loginAnswer(log: string): 'taken' | 'refused' | 'inUse' | 'failed' | null {
  let answer: ReturnType<typeof loginAnswer> = null;
  for (const line of log.split('\n')) {
    if (STARTED.test(line)) answer = null;
    else if (LOGGED_IN.test(line)) answer = 'taken';
    else if (REFUSED.test(line)) answer = 'refused';
    else if (IN_USE.test(line)) answer = 'inUse';
    else if (NOT_TAKEN.test(line) && answer !== 'taken') answer = 'failed';
  }
  return answer;
}

type Deps = {
  container: string;
  // Runs the docker command line, both outputs together.
  docker: (...args: string[]) => Promise<string>;
  now: () => number;
  // Told once the container is restarted, with when its restart got stuck.
  onRestart: (stuckSince: number) => Promise<void> | void;
};

// One pass: the container restarted when its log shows its restart stuck, once per stuck restart, never during IBKR's
// reset.
export function createGatewayWatchdog({ container, docker, now, onRestart }: Deps): () => Promise<boolean> {
  let handled: number | null = null;
  return async () => {
    const since = stuckRestart(await docker('logs', '--since', LOG_SPAN, container), now());
    if (since === null || since === handled || ibkrResetEnd(now()) !== null) return false;
    handled = since;
    await docker('restart', container);
    await onRestart(since);
    return true;
  };
}
