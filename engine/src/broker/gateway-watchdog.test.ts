import { describe, expect, it } from 'vitest';
import { deskTimeZone, zonedTime } from '../../../shared/time.ts';
import { atLoginWindow, createGatewayWatchdog, loginAnswer, loginState, readLoginState, stuckRestart } from './gateway-watchdog.ts';

// The live gateway's log as IBC writes it, around a daily restart.
const AT = (h: number, m: number, s = 0) => zonedTime(deskTimeZone, 2026, 11, 14, h, m, s);
const STUCK = [
  'remove Client 1',
  '2026-11-14 07:55:31:076 IBC: detected frame entitled: Attempt 81: Authenticating...; event=Lost focus',
  '2026-11-14 08:00:00:223 IBC: detected dialog entitled: Restart in progress; event=Opened',
  '2026-11-14 08:00:00:226 IBC: detected dialog entitled: Restart in progress; event=Activated',
  'remove Client 1',
].join('\n');
const BACK = [STUCK, '2026-11-14 08:00:08:704 IBC: detected frame entitled: IBKR Gateway; event=Opened'].join('\n');

describe('the live gateway watchdog', () => {
  it('sees a restart stuck once five minutes have passed without a gateway window, and not one that came back', () => {
    expect(stuckRestart(STUCK, AT(8, 4))).toBeNull();
    expect(stuckRestart(STUCK, AT(8, 5))).toBe(AT(8, 0));
    expect(stuckRestart(STUCK, AT(15, 0))).toBe(AT(8, 0));
    expect(stuckRestart(BACK, AT(15, 0))).toBeNull();
    expect(stuckRestart('remove Client 1\n', AT(15, 0))).toBeNull();
    // Asked by the trader picking the account, a hang is called after half a minute.
    expect(stuckRestart(STUCK, AT(8, 0, 20), 30_000)).toBeNull();
    expect(stuckRestart(STUCK, AT(8, 0, 31), 30_000)).toBe(AT(8, 0));
    expect(stuckRestart(BACK, AT(8, 0, 31), 30_000)).toBeNull();
    // A gateway closed while cut from IBKR hangs the same way, on « Shutdown API… ».
    const closed = STUCK.replace(/Restart in progress/g, 'Shutdown progress');
    expect(stuckRestart(closed, AT(8, 4))).toBeNull();
    expect(stuckRestart(closed, AT(8, 5))).toBe(AT(8, 0));
    // A second restart after the first came back: the second one counts.
    const again = [BACK, '2026-11-14 12:00:00:000 IBC: detected dialog entitled: Restart in progress; event=Opened'].join('\n');
    expect(stuckRestart(again, AT(12, 30))).toBe(AT(12, 0));
  });

  it('tells a gateway standing at its login window from one logged in, or stuck after a login', () => {
    const window = '2026-11-14 09:18:43:738 IBC: Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT';
    const loggedIn = '2026-11-14 09:22:55:027 IBC: Login has completed';
    expect(atLoginWindow(`remove Client 1\n${window}\nsocat[164] E connect: Connection refused`)).toBe(true);
    expect(atLoginWindow([window, loggedIn].join('\n'))).toBe(false);
    expect(atLoginWindow([window, loggedIn, STUCK].join('\n'))).toBe(false);
    expect(atLoginWindow([window, loggedIn, window].join('\n'))).toBe(true);
    expect(atLoginWindow('')).toBe(false);
    // A login under way (25 Dec. 2026): sent to IBKR, waiting for IBKR Mobile, approved, IB Gateway starting. Closed in
    // any of these, the session would open all the same.
    const login = [
      '2026-12-25 12:56:11:306 IBC: detected frame entitled: Authenticating...; event=Opened',
      '2026-12-25 12:56:11:335 IBC: detected dialog entitled: Second Factor Authentication; event=Opened',
      '2026-12-25 12:56:16:506 IBC: detected dialog entitled: Second Factor Authentication; event=Closed',
      '2026-12-25 12:56:22:387 IBC: detected frame entitled: Starting application...; event=Closed',
    ];
    for (let seen = 1; seen <= login.length; seen++) expect(atLoginWindow([window, ...login.slice(0, seen)].join('\n'))).toBe(false);
    expect(atLoginWindow([window, login[1]].join('\n'))).toBe(false);
    expect(atLoginWindow([window, ...login, window].join('\n'))).toBe(true);
    // Starting anew, on its way to that window; its daily restart keeps the session, which would open all the same.
    const starting = '2026-12-25 13:00:03:140 IBC: Starting Gateway';
    expect(atLoginWindow([window, ...login, loggedIn, starting].join('\n'))).toBe(true);
    expect(atLoginWindow([window, ...login, loggedIn, STUCK, starting].join('\n'))).toBe(false);
    // Refused, or IBKR out of reach: the same window stays up, nobody logged in; sent again, it is under way again.
    const sent = [window, login[0]!];
    for (const title of ['Login failed', 'Gateway']) {
      const refused = [...sent, `2026-12-25 12:56:13:000 IBC: detected dialog entitled: ${title}; event=Opened`];
      expect(atLoginWindow(refused.join('\n'))).toBe(true);
      expect(atLoginWindow([...refused, login[0]].join('\n'))).toBe(false);
    }
    // Held by the user's session elsewhere: they may still take it over from there.
    expect(atLoginWindow([...sent, '2026-12-25 12:56:13:000 IBC: detected dialog entitled: Existing session detected; event=Opened'].join('\n'))).toBe(false);
    // Once logged in, the same messages say other things.
    expect(atLoginWindow([window, ...login, loggedIn, '2026-12-25 13:00:00:000 IBC: detected dialog entitled: Gateway; event=Opened'].join('\n'))).toBe(false);
  });

  it('tells what the login window waits for, from the gateway’s own log', () => {
    const log = (...lines: string[]) => lines.map((line) => `2026-12-28 ${line}`).join('\n');
    const step = (...lines: string[]) => loginState(log(...lines)).step;
    const starting = '09:05:51:374 IBC: Starting Gateway';
    const window = '09:05:57:230 IBC: Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT';
    const sent = '09:34:58:755 IBC: detected frame entitled: Authenticating (trying for another 18 seconds)...; event=Opened';
    const code = '09:34:58:998 IBC: detected dialog entitled: Second Factor Authentication; event=Opened';
    const answered = '09:35:36:422 IBC: detected dialog entitled: Second Factor Authentication; event=Closed';
    const message = '09:35:36:552 IBC: detected dialog entitled: Gateway; event=Opened';
    const loggedIn = '09:35:42:389 IBC: Login has completed';
    // A login let in, line by line (25 Dec. 2026), socat's noise between them.
    const noise = '09:05:58:000 socat[164] E connect: Connection refused';
    expect(step(starting)).toBe('starting');
    expect(step(starting, window, noise)).toBe('login');
    expect(step(starting, window, sent)).toBe('checking');
    expect(step(starting, window, sent, code)).toBe('code');
    expect(step(starting, window, sent, code, answered)).toBe('checking');
    expect(step(starting, window, sent, code, answered, loggedIn)).toBe('in');
    // The code IBKR did not take (28 Dec. 2026): no window to type in until the gateway, which restarts by itself a minute
    // later, is back at its login.
    const refused = [starting, window, sent, code, answered, message];
    expect(step(...refused)).toBe('refused');
    const closing = '09:36:36:425 IBC: IBC closing because login has not completed after Second Factor Authentication';
    expect(step(...refused, '09:35:40:943 IBC: detected dialog entitled: Gateway; event=Deactivated', closing)).toBe('refused');
    expect(step(...refused, closing, starting)).toBe('refused');
    expect(step(...refused, closing, starting, window)).toBe('login');
    // The code left without an answer: IBC closes the gateway the same way, with no message of IBKR's.
    expect(step(starting, window, sent, code, answered, closing)).toBe('refused');
    // A wrong password: IB Gateway's message is over the login window, and takes the keys until it is closed.
    const closed = '09:35:40:943 IBC: detected dialog entitled: Gateway; event=Deactivated';
    expect(step(starting, window, sent, message)).toBe('message');
    expect(step(starting, window, message, '09:35:36:563 IBC: detected frame entitled: IBKR Gateway; event=Deactivated')).toBe('message');
    expect(step(starting, window, sent, message, closed)).toBe('login');
    expect(step(starting, window, sent, message, closed, sent, code)).toBe('code');
    const failed = '09:35:36:552 IBC: detected dialog entitled: Login failed; event=';
    expect(step(starting, window, sent, `${failed}Opened`)).toBe('message');
    expect(step(starting, window, sent, `${failed}Opened`, `${failed}Lost focus`, `${failed}Deactivated`, `${failed}Closed`)).toBe('login');
    // A message over the code's window: nothing tells what a key would reach, until that window is in front again.
    expect(step(starting, window, sent, code, message)).toBeNull();
    expect(step(starting, window, sent, code, message, '09:35:41:000 IBC: detected dialog entitled: Second Factor Authentication; event=Activated')).toBe('code');
    // The daily restart, its session kept, and a session cut then taken up again: never a window to type in.
    const restart = '09:00:00:223 IBC: detected dialog entitled: Restart in progress; event=Opened';
    expect(step(starting, window, sent, loggedIn, sent)).toBe('in');
    expect(step(starting, window, sent, loggedIn, message)).toBe('in');
    expect(step(starting, window, sent, loggedIn, restart)).toBe('restarting');
    expect(step(starting, window, sent, loggedIn, restart, starting)).toBe('restarting');
    expect(step(starting, window, sent, loggedIn, restart, starting, window, sent, loggedIn)).toBe('in');
    // Started anew, its container restarted: nobody is logged in.
    expect(step(starting, window, sent, loggedIn, starting)).toBe('starting');
    // Nothing of a login in what is read: not known, and not guessed from a line that alone says nothing.
    for (const lines of [[], [noise], [sent], [answered], [message], [closing]]) expect(step(...lines)).toBeNull();
  });

  it('marks each move of the login window, for the page to tell the one after its own keys', () => {
    const at = (time: string, line: string) => `2026-12-28 ${time} IBC: ${line}`;
    const window = at('09:05:57:230', 'Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT');
    const message = at('09:06:20:100', 'detected dialog entitled: Gateway; event=Opened');
    const closed = at('09:06:24:200', 'detected dialog entitled: Gateway; event=Deactivated');
    expect(loginState('')).toEqual({ step: null, mark: '' });
    expect(loginState(window)).toEqual({ step: 'login', mark: '2026-12-28 09:05:57:230' });
    expect(loginState([window, at('09:06:00:000', 'Setting password')].join('\n')).mark).toBe('2026-12-28 09:05:57:230');
    // Still at its login window, but no longer as it was: a login refused, then its message closed.
    expect(loginState([window, message].join('\n'))).toEqual({ step: 'message', mark: '2026-12-28 09:06:20:100' });
    expect(loginState([window, message, closed].join('\n'))).toEqual({ step: 'login', mark: '2026-12-28 09:06:24:200' });
  });

  it('reads the last day of the log, and all of it only when that day says nothing of a login', async () => {
    const window = '2026-12-26 09:05:47:000 IBC: Login dialog WINDOW_OPENED: LoginState is LOGGED_OUT';
    const code = '2026-12-28 09:34:58:998 IBC: detected dialog entitled: Second Factor Authentication; event=Opened';
    const message = '2026-12-28 09:35:36:552 IBC: detected dialog entitled: Gateway; event=Opened';
    const read = async (recent: string, whole: string) => {
      const calls: string[][] = [];
      const { step } = await readLoginState(async (...args) => (calls.push(args), args.includes('--since') ? recent : whole), 'live');
      return [step, calls.length];
    };
    // Two days at its login window (26 to 28 Dec. 2026).
    expect(await read('remove Client 1', window)).toEqual(['login', 2]);
    expect(await read(code, `${window}\n${code}`)).toEqual(['code', 1]);
    // Not known today: never what it was before.
    expect(await read(`${code}\n${message}`, window)).toEqual([null, 1]);
  });

  it('reads IBKR’s last answer to a login, a gateway started again having none yet', () => {
    const log = (...lines: string[]) => lines.map((line) => `2026-12-24 08:00:04:663 IBC: ${line}`).join('\n');
    const elsewhere = 'detected dialog entitled: Existing session detected; event=Opened';
    expect(loginAnswer(log('Starting Gateway', 'Click button: Paper Log In'))).toBeNull();
    expect(loginAnswer(log('Starting Gateway', 'Login has completed'))).toBe('taken');
    expect(loginAnswer(log('Starting Gateway', 'detected dialog entitled: Login failed; event=Opened'))).toBe('refused');
    expect(loginAnswer(log('Login has completed', 'Starting Gateway', elsewhere))).toBe('inUse');
    expect(loginAnswer(log(elsewhere, 'Login has completed'))).toBe('taken');
    expect(loginAnswer(log('Login has completed', 'Starting Gateway'))).toBeNull();
    // A wrong password as much as IBKR's maintenance (24 and 20 Dec. 2026): the log has the window's title alone.
    const message = 'detected dialog entitled: Gateway; event=Opened';
    expect(loginAnswer(log('Starting Gateway', 'detected frame entitled: IBKR Gateway; event=Opened', message, 'GATEWAY'))).toBe('failed');
    // The same window says other things once logged in.
    expect(loginAnswer(log('Starting Gateway', 'Login has completed', message))).toBe('taken');
  });

  it('restarts the container once per stuck restart, and tells it', async () => {
    const calls: string[][] = [];
    let log = STUCK;
    const told: number[] = [];
    const check = createGatewayWatchdog({
      container: 'ib-gateway-live',
      docker: async (...args) => {
        calls.push(args);
        return args[0] === 'logs' ? log : '';
      },
      now: () => AT(15, 0),
      onRestart: (since) => void told.push(since),
    });
    expect(await check()).toBe(true);
    expect(calls).toEqual([['logs', '--since', '1h', 'ib-gateway-live'], ['restart', 'ib-gateway-live']]);
    expect(told).toEqual([AT(8, 0)]);
    // The log still shows the restart until the gateway logs a window: not restarted again.
    expect(await check()).toBe(false);
    expect(calls.filter((c) => c[0] === 'restart')).toHaveLength(1);
    log = BACK;
    expect(await check()).toBe(false);
  });

  it('waits for the end of IBKR’s reset before restarting, the restart then hanging again', async () => {
    const at = { now: AT(7, 0) };
    const restarts: string[][] = [];
    const early = '2026-11-14 06:30:00:000 IBC: detected dialog entitled: Restart in progress; event=Opened';
    const check = createGatewayWatchdog({
      container: 'ib-gateway-live',
      docker: async (...args) => (args[0] === 'restart' ? (restarts.push(args), '') : early),
      now: () => at.now,
      onRestart: () => {},
    });
    expect(await check()).toBe(false);
    at.now = AT(7, 45);
    expect(await check()).toBe(true);
    expect(restarts).toHaveLength(1);
  });
});
