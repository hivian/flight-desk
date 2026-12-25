import { describe, expect, it } from 'vitest';
import { deskTimeZone, zonedTime } from '../../../shared/time.ts';
import { atLoginWindow, createGatewayWatchdog, loginAnswer, stuckRestart } from './gateway-watchdog.ts';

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
