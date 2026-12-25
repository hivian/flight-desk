import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountChoice } from '../../shared/schemas.ts';
import { createAccountSession, NeedsLogin, type Running } from './account-session.ts';

type Prepared = { mode: AccountChoice; id: number };

// A session over scripted accounts: `refuse` lists the modes prepare fails on, `failStart` those that fail to start,
// `held` those whose connection waits until its gate opens (IBKR cut from its servers), `lost` the connections gone since
// they opened; `closes`: how long the live gateway takes to close its session.
function sessionOver({ refuse = new Map<AccountChoice, Error>(), failStart = new Set<number>(), cutOff = new Set<AccountChoice>(), held = new Map<AccountChoice, Promise<void>>(), lost = new Set<number>(), closes = async (_signal?: AbortSignal) => undefined as void } = {}) {
  let next = 0;
  const events: string[] = [];
  const session = createAccountSession<Prepared>({
    prepare: async (mode, signal) => {
      signal.addEventListener('abort', () => events.push(`abandon ${mode}`));
      await held.get(mode);
      const refused = refuse.get(mode);
      if (refused) throw refused;
      return { mode, id: ++next };
    },
    start: async ({ mode, id }): Promise<Running> => {
      if (failStart.has(id)) throw new Error(`start ${id}`);
      events.push(`start ${mode} ${id}`);
      return { mode, stop: async () => void events.push(`stop ${id}`), dropBroker: () => void events.push(`drop ${id}`), connected: () => !cutOff.has(mode) };
    },
    idle: async (): Promise<Running> => {
      events.push('idle');
      return { mode: null, stop: async () => void events.push('stop idle'), dropBroker: () => undefined, connected: () => false };
    },
    discard: ({ id }) => void events.push(`discard ${id}`),
    connected: ({ id }) => !lost.has(id),
    closeSession: async (mode, signal) => {
      events.push(`close ${mode}`);
      await closes(signal);
    },
    remember: (mode) => void events.push(`remember ${mode}`),
    swapDelayMs: 0,
    answerWithinMs: ANSWER_MS,
    chosenWithinMs: CHOSEN_MS,
    log: () => undefined,
  });
  return { session, events };
}

const ANSWER_MS = 20;
const CHOSEN_MS = 60;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const gate = () => {
  let open = () => undefined as void;
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
};

describe('account session', () => {
  it('starts on paper when the live account cannot be opened, keeping live chosen', async () => {
    const { session, events } = sessionOver({ refuse: new Map([['live', new NeedsLogin('not connected')]]) });
    await session.open('live');
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start paper 1']);
  });

  it('asks for the login window when the live gateway waits for it, and leaves the desk where it was', async () => {
    const { session } = sessionOver({ refuse: new Map([['live', new NeedsLogin('not connected')]]) });
    await session.open('paper');
    expect(await session.switchTo('live')).toEqual({ error: 'not connected', needsLogin: true });
    expect(session.mode()).toBe('paper');
  });

  it('switches after the answer left, refusing a second switch meanwhile', async () => {
    const { session, events } = sessionOver();
    await session.open('paper');
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    expect(await session.switchTo('paper')).toEqual({ error: 'Account switch already under way.' });
    await settle();
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['start paper 1', 'stop 1', 'start live 2', 'remember live']);
  });

  it('closes the live gateway session when the desk leaves the live account for paper', async () => {
    const { session, events } = sessionOver();
    await session.open('live');
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    await settle();
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start live 1', 'stop 1', 'close live', 'start paper 2', 'remember paper']);
  });

  it('falls back to paper when the new account fails to start, closing what it opened', async () => {
    const { session, events } = sessionOver({ failStart: new Set([2]) });
    await session.open('paper');
    await session.switchTo('live');
    await settle();
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start paper 1', 'stop 1', 'discard 2', 'start paper 3']);
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
  });

  it('logs out: the broker drops, the desk stays on the account until it is picked again', async () => {
    const { session, events } = sessionOver();
    await session.open('live');
    expect(await session.logout()).toEqual({ loggedOut: 'live' });
    expect(await session.logout()).toEqual({ error: 'No IBKR session to close.' });
    expect(session.loggedOut()).toBe(true);
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(session.loggedOut()).toBe(false);
    expect(events).toEqual(['start live 1', 'close live', 'drop 1', 'stop 1', 'start live 2', 'remember live']);
  });

  it('closes the session of an account cut off from IBKR when it is picked again, and goes on as after a logout', async () => {
    const refuse = new Map<AccountChoice, Error>();
    const cutOff = new Set<AccountChoice>();
    const { session, events } = sessionOver({ refuse, cutOff });
    await session.open('live');
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    // The gateway stuck: closed through IBC, it comes back at its login window, which the page shows.
    cutOff.add('live');
    refuse.set('live', new NeedsLogin('not connected'));
    expect(await session.switchTo('live')).toEqual({ error: 'not connected', needsLogin: true });
    expect(session.loggedOut()).toBe(true);
    // Asked again while it restarts: no second close.
    expect(await session.switchTo('live')).toEqual({ error: 'not connected', needsLogin: true });
    refuse.delete('live');
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(session.loggedOut()).toBe(false);
    expect(events).toEqual(['start live 1', 'close live', 'drop 1', 'stop 1', 'start live 2', 'remember live']);
  });

  it('opens anew an account cut off from a broker with no session to close', async () => {
    const events: string[] = [];
    let cut = false;
    const session = createAccountSession<Prepared>({
      prepare: async (mode) => ({ mode, id: 1 }),
      start: async ({ mode }) => ({ mode, stop: async () => void events.push('stop'), dropBroker: () => undefined, connected: () => !cut }),
      idle: async () => ({ mode: null, stop: async () => undefined, dropBroker: () => undefined, connected: () => false }),
      discard: () => undefined,
      connected: () => true,
      closeSession: null,
      remember: () => undefined,
      swapDelayMs: 0,
      answerWithinMs: ANSWER_MS,
    chosenWithinMs: CHOSEN_MS,
      log: () => undefined,
    });
    await session.open('paper');
    cut = true;
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    await settle();
    expect(events).toEqual(['stop']);
  });

  it('answers a switch to an account slow to open, lets another be picked meanwhile, and closes the slow one on arrival', async () => {
    const paper = gate();
    const { session, events } = sessionOver({ held: new Map([['paper', paper.closed]]) });
    await session.open('live');
    await session.logout();
    // The 17:24 case: the paper gateway cut from IBKR, its connection waits on each stock of the lists.
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    expect(session.state()).toEqual({ switching: 'paper', failure: null });
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    expect(await session.switchTo('sim')).toEqual({ switching: 'sim' });
    await settle();
    expect(session.mode()).toBe('sim');
    expect(session.state()).toEqual({ switching: null, failure: null });
    paper.open();
    await settle();
    expect(session.mode()).toBe('sim');
    expect(events).toEqual(['start live 1', 'close live', 'drop 1', 'stop 1', 'close live', 'start sim 2', 'remember sim', 'discard 3']);
  });

  it('hands a slow account to the trader who picks it again while it opens, through the one connection under way', async () => {
    const paper = gate();
    const { session, events } = sessionOver({ held: new Map([['paper', paper.closed]]) });
    await session.open('sim');
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    expect(await session.switchTo('sim')).toEqual({ switching: 'sim' });
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    paper.open();
    await settle();
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start sim 1', 'stop 1', 'start paper 2', 'remember paper']);
  });

  it('tells the page waiting on a slow account why it did not open', async () => {
    const paper = gate();
    const refuse = new Map<AccountChoice, Error>([['paper', new Error('IB Gateway unreachable.')]]);
    const { session } = sessionOver({ refuse, held: new Map([['paper', paper.closed]]) });
    await session.open('sim');
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    paper.open();
    await settle();
    expect(session.state()).toEqual({ switching: null, failure: 'IB Gateway unreachable.' });
    expect(session.mode()).toBe('sim');
  });

  it('starts on the Simulation when paper does not open, or not in time, rather than stopping the engine', async () => {
    const refused = sessionOver({ refuse: new Map([['paper', new Error('IB Gateway unreachable.')]]) });
    await refused.session.open('paper');
    expect(refused.session.mode()).toBe('sim');

    const paper = gate();
    const { session, events } = sessionOver({ held: new Map([['paper', paper.closed]]) });
    await session.open('paper');
    expect(session.mode()).toBe('sim');
    paper.open();
    await settle();
    expect(events).toEqual(['start sim 1', 'discard 2']);
  });

  it('waits longer for the account chosen than for the next ones', async () => {
    const live = gate();
    const { session, events } = sessionOver({ held: new Map([['live', live.closed]]) });
    setTimeout(live.open, ANSWER_MS * 2);
    await session.open('live');
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['start live 1']);
  });

  it('serves the page with no account when neither paper nor the Simulation opens, then opens the one picked', async () => {
    const refuse = new Map<AccountChoice, Error>([
      ['paper', new Error('IB Gateway unreachable.')],
      ['sim', new Error('No Alpaca keys.')],
    ]);
    const { session, events } = sessionOver({ refuse });
    await session.open('paper');
    expect(session.mode()).toBeNull();
    expect(session.state()).toEqual({ switching: null, failure: 'Paper account: IB Gateway unreachable.\nSimulation: No Alpaca keys.' });
    expect(events).toEqual(['idle']);
    // No IBKR session to close with no account open.
    expect(await session.logout()).toEqual({ error: 'No IBKR session to close.' });
    // Still refused: the page says why, the desk stays without account.
    expect(await session.switchTo('sim')).toEqual({ error: 'No Alpaca keys.' });
    expect(session.mode()).toBeNull();
    // The keys given: the Simulation opens in its place.
    refuse.delete('sim');
    expect(await session.switchTo('sim')).toEqual({ switching: 'sim' });
    await settle();
    expect(session.mode()).toBe('sim');
    expect(events).toEqual(['idle', 'stop idle', 'start sim 1', 'remember sim']);
  });

  it('tries paper after a Simulation chosen that no longer opens', async () => {
    const { session, events } = sessionOver({ refuse: new Map([['sim', new Error('No Alpaca keys.')]]) });
    await session.open('sim');
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start paper 1']);
  });

  it('stops what runs when the process stops, the broker session left for the next start', async () => {
    const { session, events } = sessionOver();
    await session.open('paper');
    await session.close();
    expect(events).toEqual(['start paper 1', 'stop 1']);
    expect(session.mode()).toBeNull();
    // Nothing running: nothing to stop.
    await session.close();
    expect(events).toHaveLength(2);
  });

  it('keeps the broker when its session could not be closed', async () => {
    const dropBroker = vi.fn();
    const session = createAccountSession<Prepared>({
      prepare: async (mode) => ({ mode, id: 1 }),
      start: async ({ mode }) => ({ mode, stop: async () => undefined, dropBroker, connected: () => true }),
      idle: async () => ({ mode: null, stop: async () => undefined, dropBroker: () => undefined, connected: () => false }),
      discard: () => undefined,
      connected: () => true,
      closeSession: async () => {
        throw new Error('IB Gateway does not answer');
      },
      remember: () => undefined,
      swapDelayMs: 0,
      answerWithinMs: ANSWER_MS,
    chosenWithinMs: CHOSEN_MS,
      log: () => undefined,
    });
    await session.open('paper');
    expect(await session.logout()).toEqual({ error: 'IB Gateway does not answer' });
    expect(dropBroker).not.toHaveBeenCalled();
  });
});

// The window that asks for the IBKR login, over a desk on another account: the account opens on its yes alone.
describe('the live account’s login window', () => {
  const MINUTE = 60_000;
  // The windows asking, one a page.
  const PAGE = 'page';
  const OTHER = 'other page';
  const STILL_CLOSING = 'The previous live session is still closing: wait a moment before logging in.';
  afterEach(() => vi.useRealTimers());
  // Where the desk may be as the window opens.
  const FROM: { from: string; mode: AccountChoice | null; start: (session: ReturnType<typeof sessionOver>['session'], refuse: Map<AccountChoice, Error>) => Promise<void> }[] = [
    { from: 'the paper account', mode: 'paper', start: (session) => session.open('paper') },
    { from: 'the Simulation', mode: 'sim', start: (session) => session.open('sim') },
    {
      from: 'the live account logged out',
      mode: 'live',
      start: async (session) => {
        await session.open('live');
        await session.logout();
      },
    },
    {
      from: 'no account',
      mode: null,
      start: async (session, refuse) => {
        for (const mode of ['paper', 'sim'] as const) refuse.set(mode, new Error('closed'));
        await session.open('paper');
      },
    },
  ];
  const opened = (events: string[]) => events.filter((event) => event.startsWith('start'));

  it.each(FROM)('opens it from $from once IBKR let the trader in and the window says yes, through one connection', async ({ mode, start }) => {
    const refuse = new Map<AccountChoice, Error>();
    const { session, events } = sessionOver({ refuse });
    await start(session, refuse);
    refuse.set('live', new NeedsLogin('not connected'));
    expect(await session.switchTo('live')).toEqual({ error: 'not connected', needsLogin: true });
    expect(await session.askLive(PAGE)).toEqual({ error: 'not connected', needsLogin: true });
    refuse.delete('live');
    const before = [...events];
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    await settle();
    // Ready, and nothing more: the desk has not moved, no switch is told to the pages.
    expect(session.mode()).toBe(mode);
    expect(session.state().switching).toBeNull();
    expect(events).toEqual(before);
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(session.mode()).toBe('live');
    expect(session.loggedOut()).toBe(false);
    expect(events.slice(before.length).filter((event) => !event.startsWith('stop'))).toEqual([expect.stringMatching(/^start live/), 'remember live']);
  });

  it.each(FROM)('never opens it from $from once the window is closed, whatever was under way, and closes the session IBKR let in', async ({ mode, start }) => {
    for (const when of ['opening', 'opening, told so', 'ready'] as const) {
      const refuse = new Map<AccountChoice, Error>();
      const held = new Map<AccountChoice, Promise<void>>();
      const { session, events } = sessionOver({ refuse, held });
      await start(session, refuse);
      const live = gate();
      held.set('live', live.closed);
      const before = [...events];
      if (when === 'ready') live.open();
      const asked = session.askLive(PAGE);
      if (when !== 'opening') expect(await asked).toEqual({ ready: when === 'ready' });
      session.giveUpLive(PAGE);
      live.open();
      await asked;
      await settle();
      expect(session.mode(), when).toBe(mode);
      expect(opened(events), when).toEqual(opened(before));
      expect(events.slice(before.length).filter((event) => event !== 'abandon live').sort(), when).toEqual(['close live', expect.stringMatching(/^discard/)]);
      // Told twice (the window closed, then its page): nothing more to close.
      const told = events.length;
      session.giveUpLive(PAGE);
      await settle();
      expect(events, when).toHaveLength(told);
    }
  });

  it('takes two minutes of silence for a no, and asks for the login again when the page comes back', async () => {
    vi.useFakeTimers();
    const refuse = new Map<AccountChoice, Error>();
    const { session, events } = sessionOver({ refuse });
    await session.open('paper');
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    // Asked again in time (a tab in the background asks once a minute, IBKR Mobile takes the screen for one): still there.
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(events).toEqual(['start paper 1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(['start paper 1', 'discard 2', 'close live']);
    // The gateway back at its login window: the page that comes back after that logs in again, and goes through.
    refuse.set('live', new NeedsLogin('not connected'));
    expect(await session.askLive(PAGE)).toEqual({ error: 'not connected', needsLogin: true });
    refuse.delete('live');
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await vi.advanceTimersByTimeAsync(5);
    expect(session.mode()).toBe('live');
  });

  it('gives up an account still opening two minutes after its page was last heard', async () => {
    vi.useFakeTimers();
    const live = gate();
    const { session, events } = sessionOver({ held: new Map([['live', live.closed]]) });
    await session.open('sim');
    void session.askLive(PAGE);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    live.open();
    await vi.advanceTimersByTimeAsync(5);
    expect(events).toEqual(['start sim 1', 'abandon live', 'close live', 'discard 2']);
    expect(session.mode()).toBe('sim');
  });

  it('never closes the session of a live account the desk is on', async () => {
    vi.useFakeTimers();
    const cutOff = new Set<AccountChoice>();
    const { session, events } = sessionOver({ cutOff });
    // Opened from its window: that window closing after all, or going silent, is no longer about it.
    await session.open('paper');
    await session.askLive(PAGE);
    await session.switchTo('live');
    await vi.advanceTimersByTimeAsync(5);
    const running = [...events];
    session.giveUpLive(PAGE);
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    // Another page still on its login window: sent to the account that is open.
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    session.giveUpLive(PAGE);
    // Cut from IBKR, its gateway comes back by itself: left alone too, the page told to wait, as its switch would close
    // the session to connect again.
    cutOff.add('live');
    expect(await session.askLive(PAGE)).toEqual({ ready: false });
    session.giveUpLive(PAGE);
    cutOff.delete('live');
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(events).toEqual(running);
    expect(session.mode()).toBe('live');
    expect(session.loggedOut()).toBe(false);
  });

  it('leaves the account picked on another page to open, the window there or closed', async () => {
    vi.useFakeTimers();
    const live = gate();
    const { session, events } = sessionOver({ held: new Map([['live', live.closed]]) });
    await session.open('paper');
    void session.askLive(PAGE);
    const picked = session.switchTo('live');
    await vi.advanceTimersByTimeAsync(ANSWER_MS);
    expect(await picked).toEqual({ switching: 'live' });
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    session.giveUpLive(PAGE);
    live.open();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(events).toEqual(['start paper 1', 'stop 1', 'start live 2', 'remember live']);
  });

  it('opens at once, with no window, a live account IBKR already let in, and resumes it at the start', async () => {
    const picked = sessionOver();
    await picked.session.open('paper');
    expect(await picked.session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(picked.events).toEqual(['start paper 1', 'stop 1', 'start live 2', 'remember live']);
    const restarted = sessionOver();
    await restarted.session.open('live');
    expect(restarted.events).toEqual(['start live 1']);
  });

  it('says the session of the window before still closes, never that the account opens', async () => {
    const closed = gate();
    const refuse = new Map<AccountChoice, Error>();
    const { session, events } = sessionOver({ refuse, closes: () => closed.closed });
    await session.open('paper');
    await session.askLive(PAGE);
    session.giveUpLive(PAGE);
    // The gateway about to go would have let it in, then dropped it: the pick brings the window up, which says to wait.
    expect(await session.switchTo('live')).toEqual({ error: STILL_CLOSING, needsLogin: true });
    expect(await session.askLive(PAGE)).toEqual({ error: STILL_CLOSING });
    expect(events).toEqual(['start paper 1', 'discard 2', 'close live']);
    refuse.set('live', new NeedsLogin('not connected'));
    closed.open();
    await settle();
    expect(await session.askLive(PAGE)).toEqual({ error: 'not connected', needsLogin: true });
    expect(session.mode()).toBe('paper');
  });

  it('abandons the connection given up at once, and opens on another when the live account is picked again', async () => {
    const live = gate();
    const held = new Map<AccountChoice, Promise<void>>([['live', live.closed]]);
    const { session, events } = sessionOver({ held });
    await session.open('paper');
    expect(await session.askLive(PAGE)).toEqual({ ready: false });
    session.giveUpLive(PAGE);
    expect(events).toEqual(['start paper 1', 'abandon live']);
    await settle();
    // Hundreds of stocks may keep the first one busy for minutes: the second does not wait for it.
    held.delete('live');
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(events).toEqual(['start paper 1', 'abandon live', 'close live', 'stop 1', 'start live 2', 'remember live']);
    live.open();
    await settle();
    expect(events.at(-1)).toBe('discard 3');
    expect(session.mode()).toBe('live');
  });

  it('never opens on the connection given up, the live account picked while it still arrives', async () => {
    const first = gate();
    const second = gate();
    const held = new Map<AccountChoice, Promise<void>>([['live', first.closed]]);
    const { session, events } = sessionOver({ held });
    await session.open('paper');
    void session.askLive(PAGE);
    session.giveUpLive(PAGE);
    await settle();
    held.set('live', second.closed);
    const picked = session.switchTo('live');
    first.open();
    await settle();
    expect(events).toEqual(['start paper 1', 'abandon live', 'close live', 'discard 2']);
    second.open();
    expect(await picked).toEqual({ switching: 'live' });
    await settle();
    expect(events.slice(4)).toEqual(['stop 1', 'start live 3', 'remember live']);
  });

  it('closes again a session logged in to while the one before was closing', async () => {
    const closed = gate();
    const { session, events } = sessionOver({ closes: () => closed.closed });
    await session.open('paper');
    await session.askLive(PAGE);
    session.giveUpLive(PAGE);
    await session.askLive(PAGE);
    session.giveUpLive(PAGE);
    closed.open();
    await settle();
    expect(events).toEqual(['start paper 1', 'discard 2', 'close live', 'close live']);
  });

  it('opens the live account again a minute after its session was to close, Docker never answering', async () => {
    vi.useFakeTimers();
    let late: AbortSignal | undefined;
    const { session } = sessionOver({
      closes: (signal) => {
        late = signal;
        return new Promise<void>(() => undefined);
      },
    });
    await session.open('paper');
    await session.askLive(PAGE);
    session.giveUpLive(PAGE);
    await vi.advanceTimersByTimeAsync(MINUTE - 1_000);
    expect(await session.switchTo('live')).toMatchObject({ needsLogin: true });
    expect(late?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    // Told to go no further: a restart coming now would cut the account opened since.
    expect(late?.aborted).toBe(true);
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await vi.advanceTimersByTimeAsync(5);
    expect(session.mode()).toBe('live');
  });

  it('opens nothing on a connection lost since it was ready, and asks IBKR again', async () => {
    const refuse = new Map<AccountChoice, Error>();
    const lost = new Set<number>();
    const { session, events } = sessionOver({ refuse, lost });
    await session.open('paper');
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    // Its gateway restarted: told as it is, to the window as to the switch it asks for.
    lost.add(2);
    refuse.set('live', new NeedsLogin('not connected'));
    expect(await session.askLive(PAGE)).toEqual({ error: 'not connected', needsLogin: true });
    refuse.delete('live');
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    lost.add(3);
    refuse.set('live', new NeedsLogin('not connected'));
    expect(await session.switchTo('live')).toEqual({ error: 'not connected', needsLogin: true });
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start paper 1', 'discard 2', 'discard 3']);
  });

  it('keeps the login under way until the last page asking for it has closed its window, or gone silent', async () => {
    vi.useFakeTimers();
    const { session, events } = sessionOver();
    await session.open('paper');
    await session.askLive(PAGE);
    await session.askLive(OTHER);
    session.giveUpLive(PAGE);
    expect(await session.askLive(OTHER)).toEqual({ ready: true });
    // A page that never asked has nothing to give up.
    session.giveUpLive('unknown');
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(events).toEqual(['start paper 1']);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(['start paper 1', 'discard 2', 'close live']);
  });

  it('goes on without the live session when it could not be closed, and says it in the journal', async () => {
    const { session, events } = sessionOver({ closes: async () => Promise.reject(new Error('docker is out')) });
    await session.open('paper');
    await session.askLive(PAGE);
    session.giveUpLive(PAGE);
    await settle();
    expect(session.mode()).toBe('paper');
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    expect(events.slice(0, 3)).toEqual(['start paper 1', 'discard 2', 'close live']);
  });

  it('drops what it waited for when the process stops, the broker session left for the next start', async () => {
    vi.useFakeTimers();
    const { session, events } = sessionOver();
    await session.open('paper');
    await session.askLive(PAGE);
    await session.close();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(events).toEqual(['start paper 1', 'discard 2', 'stop 1']);
  });

  it('answers the window while the desk changes accounts, as any other switch', async () => {
    const { session } = sessionOver();
    await session.open('paper');
    await session.switchTo('sim');
    expect(await session.askLive(PAGE)).toEqual({ error: 'Account switch already under way.' });
  });
});
