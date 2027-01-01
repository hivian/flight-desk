import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountChoice } from '../../shared/schemas.ts';
import { createAccountSession, NeedsLogin, type Running } from './account-session.ts';

type Prepared = { mode: AccountChoice; id: number };

// A session over scripted accounts: `refuse` lists the modes prepare fails on, `failStart` those that fail to start,
// `held` those whose connection waits until its gate opens (IBKR cut from its servers), `lost` the connections gone since
// they opened; `closes`: how long the live gateway takes to close its session; `serving`: the modes whose server answers
// while their start still waits for its gate; `world`: the time, whether the live gateway answers when it is asked, once
// `asking` lets it, and how many times it was.
type World = { now: number; liveAnswers: boolean; asking?: Promise<void>; asked?: number };
function sessionOver({ world = { now: 0, liveAnswers: false } as World, serving = new Map<AccountChoice, Promise<void>>(), refuse = new Map<AccountChoice, Error>(), failStart = new Set<number>(), cutOff = new Set<AccountChoice>(), held = new Map<AccountChoice, Promise<void>>(), lost = new Set<number>(), closes = async (_signal?: AbortSignal) => undefined as void } = {}) {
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
      await serving.get(mode);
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
    liveAnswers: async () => {
      world.asked = (world.asked ?? 0) + 1;
      await world.asking;
      return world.liveAnswers;
    },
    now: () => world.now,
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
      liveAnswers: async () => false,
      now: () => 0,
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
      liveAnswers: async () => false,
      now: () => 0,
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

// IBKR cut on the live account: the paper one opens in its place, and the trader alone goes back.
describe('the live account cut off from IBKR', () => {
  const MINUTE = 60_000;
  const LOOK_MS = 5_000;
  const PAGE = 'page';
  // The desk on its live account, looked at as the engine does, every five seconds of its clock.
  async function onLive(options: Parameters<typeof sessionOver>[0] = {}) {
    // Away from IBKR's daily reset.
    const world: World = { now: Date.parse('2027-01-05T13:00:00Z'), liveAnswers: false };
    const cutOff = new Set<AccountChoice>();
    const { session, events } = sessionOver({ world, ...options, cutOff });
    await session.open('live');
    const pass = async (ms: number) => {
      for (const end = world.now + ms; world.now < end; ) {
        world.now += LOOK_MS;
        session.watchLive();
        await new Promise((resolve) => setImmediate(resolve));
      }
      await settle();
    };
    await pass(LOOK_MS);
    events.length = 0;
    return { session, events, world, cutOff, pass };
  }
  // Cut for the five minutes, and the paper account opened in its place.
  async function onPaper(options: Parameters<typeof sessionOver>[0] = {}) {
    const desk = await onLive(options);
    desk.cutOff.add('live');
    await desk.pass(6 * MINUTE);
    expect(desk.session.mode()).toBe('paper');
    return desk;
  }

  it('opens the paper account after five minutes, the time told before, its session and the live choice kept', async () => {
    const { session, events, world, cutOff, pass } = await onLive();
    expect(session.outage()).toEqual({});
    cutOff.add('live');
    await pass(LOOK_MS);
    const cutAt = world.now;
    expect(session.outage()).toEqual({ paperAt: cutAt + 5 * MINUTE });
    await pass(5 * MINUTE - LOOK_MS);
    expect(session.mode()).toBe('live');
    expect(events).toEqual([]);
    await pass(2 * LOOK_MS);
    expect(session.mode()).toBe('paper');
    // Neither « close live », the trader would have to log in again, nor « remember paper ».
    expect(events).toEqual(['stop 1', 'start paper 2']);
    expect(session.outage()).toEqual({ standIn: 'cut' });
  });

  it('stays on the live account through a cut of a minute', async () => {
    const { session, events, cutOff, pass } = await onLive();
    cutOff.add('live');
    await pass(MINUTE);
    cutOff.delete('live');
    await pass(10 * MINUTE);
    expect(session.mode()).toBe('live');
    expect(session.outage()).toEqual({});
    expect(events).toEqual([]);
  });

  it('says when the live account answers again, and goes back on the trader’s pick alone', async () => {
    const { session, events, world, cutOff, pass } = await onPaper();
    world.liveAnswers = true;
    cutOff.delete('live');
    await pass(2 * MINUTE);
    expect(session.outage()).toEqual({ standIn: 'back' });
    await pass(10 * MINUTE);
    expect(session.mode()).toBe('paper');
    world.liveAnswers = false;
    await pass(2 * MINUTE);
    expect(session.outage()).toEqual({ standIn: 'cut' });
    world.liveAnswers = true;
    await pass(2 * MINUTE);
    events.length = 0;
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(session.mode()).toBe('live');
    expect(session.outage()).toEqual({});
    // Its session was there: nothing closed it.
    expect(events).toEqual(['stop 2', 'start live 3', 'remember live']);
  });

  it('closes the session of a live account still cut off when it is picked again, as from the live account itself', async () => {
    const refuse = new Map<AccountChoice, Error>();
    const { session, events } = await onPaper({ refuse });
    refuse.set('live', new NeedsLogin('not connected'));
    events.length = 0;
    expect(await session.switchTo('live')).toEqual({ error: 'not connected', needsLogin: true });
    expect(events).toEqual(['close live']);
    expect(session.mode()).toBe('paper');
    expect(session.outage()).toEqual({ standIn: 'cut' });
    // Let in by IBKR, the window opens it as ever.
    refuse.clear();
    expect(await session.askLive(PAGE)).toEqual({ ready: true });
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    await settle();
    expect(session.mode()).toBe('live');
  });

  it('never closes the session of a live account opening behind a login window, picked from another page', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const opening = gate();
    const { session, events } = await onPaper({ held });
    events.length = 0;
    held.set('live', opening.closed);
    expect(await session.askLive(PAGE)).toEqual({ ready: false });
    const picked = session.switchTo('live');
    opening.open();
    await picked;
    await settle();
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['stop 2', 'start live 3', 'remember live']);
  });

  it('follows the account picked last while the live session closes', async () => {
    const closed = gate();
    const { session } = await onPaper({ closes: () => closed.closed });
    const live = session.switchTo('live');
    await settle();
    void session.switchTo('sim');
    await settle();
    closed.open();
    expect(await live).toEqual({ error: 'Account switch already under way.' });
    await settle();
    expect(session.mode()).toBe('sim');
  });

  it('keeps the paper account for good once the trader picks it, the live session closed', async () => {
    const { session, events, pass } = await onPaper();
    events.length = 0;
    expect(await session.switchTo('paper', true)).toEqual({ switching: 'paper' });
    await settle();
    expect(events).toEqual(['remember paper', 'close live']);
    expect(session.outage()).toEqual({});
    await pass(10 * MINUTE);
    expect(session.mode()).toBe('paper');
  });

  it('opens nothing in the live account’s place while the trader reconnects it, the paper account already opening included', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const refuse = new Map<AccountChoice, Error>();
    const closed = gate();
    const paper = gate();
    const { session, events, cutOff, pass } = await onLive({ held, refuse, closes: () => closed.closed });
    cutOff.add('live');
    refuse.set('live', new NeedsLogin('not connected'));
    held.set('paper', paper.closed);
    await pass(6 * MINUTE);
    expect(session.outage()).toEqual({ paperAt: null });
    const live = session.switchTo('live');
    paper.open();
    await pass(10 * MINUTE);
    expect([session.mode(), session.outage()]).toEqual(['live', {}]);
    closed.open();
    expect(await live).toEqual({ error: 'not connected', needsLogin: true });
    expect(events).toEqual(['close live', 'discard 2', 'drop 1']);
    // Left there, the login not done: the five minutes count again.
    await pass(4 * MINUTE);
    expect(session.mode()).toBe('live');
    await pass(2 * MINUTE);
    expect([session.mode(), session.loggedOut()]).toEqual(['paper', false]);
  });

  it('opens nothing in its place either while the trader logs it out', async () => {
    const closed = gate();
    const { session, cutOff, pass } = await onLive({ closes: () => closed.closed });
    cutOff.add('live');
    await pass(4 * MINUTE);
    const out = session.logout();
    await pass(10 * MINUTE);
    closed.open();
    expect(await out).toEqual({ loggedOut: 'live' });
    await pass(10 * MINUTE);
    expect([session.mode(), session.loggedOut()]).toEqual(['live', true]);
  });

  it('never takes another account for logged out when the live session ends after it opened', async () => {
    const closed = gate();
    let first = true;
    const closes = async () => {
      if (first) {
        first = false;
        await closed.closed;
      }
    };
    const { session, cutOff } = await onLive({ closes });
    cutOff.add('live');
    const live = session.switchTo('live');
    await session.switchTo('sim');
    await settle();
    closed.open();
    expect(await live).toEqual({ error: 'Account switch already under way.' });
    await settle();
    expect([session.mode(), session.loggedOut()]).toEqual(['sim', false]);
  });

  it('follows the account picked last, still opening when the live session reconnected before it has closed', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const closed = gate();
    const sim = gate();
    held.set('sim', sim.closed);
    const { session, cutOff } = await onLive({ held, closes: () => closed.closed });
    cutOff.add('live');
    const live = session.switchTo('live');
    const last = session.switchTo('sim');
    closed.open();
    expect(await live).toEqual({ error: 'Account switch already under way.' });
    sim.open();
    await last;
    await settle();
    expect(session.mode()).toBe('sim');
  });

  it('follows it too when it was opening already, picked again after the live account', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const closed = gate();
    const sim = gate();
    held.set('sim', sim.closed);
    const { session, cutOff } = await onLive({ held, closes: () => closed.closed });
    cutOff.add('live');
    const first = session.switchTo('sim');
    const live = session.switchTo('live');
    expect(await session.switchTo('sim')).toEqual({ switching: 'sim' });
    closed.open();
    expect(await live).toEqual({ error: 'Account switch already under way.' });
    sim.open();
    await first;
    await settle();
    expect(session.mode()).toBe('sim');
  });

  it('stays on paper when the trader says so after having asked for the live account, its session still closing', async () => {
    const closed = gate();
    const { session, events, pass } = await onPaper({ closes: () => closed.closed });
    const live = session.switchTo('live');
    await settle();
    expect(await session.switchTo('paper', true)).toEqual({ switching: 'paper' });
    closed.open();
    expect(await live).toEqual({ error: 'Account switch already under way.' });
    await pass(10 * MINUTE);
    expect([session.mode(), session.outage()]).toEqual(['paper', {}]);
    expect(events).not.toContain('start live 3');
  });

  it('still stands in for the live account after the paper one, cut off too, is reconnected', async () => {
    const { session, events, cutOff, pass } = await onPaper();
    cutOff.add('paper');
    events.length = 0;
    const paper = session.switchTo('paper');
    cutOff.delete('paper');
    expect(await paper).toEqual({ switching: 'paper' });
    await settle();
    // Neither « remember paper » nor « close live »: nobody said to stay.
    expect(events).toEqual(['close paper', 'drop 2', 'stop 2', 'start paper 3']);
    expect([session.mode(), session.outage()]).toEqual(['paper', { standIn: 'cut' }]);
    // Said while it is cut off: kept as it is, to be reconnected from its own caution.
    cutOff.add('paper');
    events.length = 0;
    expect(await session.switchTo('paper', true)).toEqual({ switching: 'paper' });
    await pass(10 * MINUTE);
    expect(events).toEqual(['remember paper', 'close live']);
    expect([session.mode(), session.outage()]).toEqual(['paper', {}]);
  });

  it('keeps standing in when the trader gives up another account they had picked', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const sim = gate();
    const { session, events } = await onPaper({ held });
    held.set('sim', sim.closed);
    events.length = 0;
    const picked = session.switchTo('sim');
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    sim.open();
    await picked;
    await settle();
    expect(events).toEqual(['discard 3']);
    expect(session.outage()).toEqual({ standIn: 'cut' });
  });

  it('says the paper account stands in as soon as its server answers, before it has fully started', async () => {
    const serving = new Map<AccountChoice, Promise<void>>();
    const started = gate();
    serving.set('paper', started.closed);
    const { session, events, cutOff, pass } = await onLive({ serving });
    cutOff.add('live');
    await pass(6 * MINUTE);
    expect(events).toEqual(['stop 1', 'start paper 2']);
    expect(session.outage()).toEqual({ standIn: 'cut' });
    started.open();
    await settle();
    expect(session.outage()).toEqual({ standIn: 'cut' });
  });

  it('says nothing of the kind while an account the trader picked starts, and stands in after all when it fails', async () => {
    const serving = new Map<AccountChoice, Promise<void>>();
    const started = gate();
    serving.set('sim', started.closed);
    const { session, events } = await onLive({ serving });
    await session.switchTo('sim');
    await settle();
    expect(events).toEqual(['stop 1', 'close live', 'start sim 2']);
    expect(session.outage()).toEqual({});
    started.open();
    await settle();
    expect(session.outage()).toEqual({});
    const failing = await onLive({ failStart: new Set([2]) });
    await failing.session.switchTo('sim');
    await settle();
    expect([failing.session.mode(), failing.session.outage()]).toEqual(['paper', { standIn: 'cut' }]);
  });

  it('asks the live account once more before closing its session: back since the last time, it opens as it is', async () => {
    const { session, events, world, cutOff } = await onPaper();
    const answered = gate();
    world.asking = answered.closed;
    world.asked = 0;
    world.liveAnswers = true;
    cutOff.delete('live');
    events.length = 0;
    // Being asked already, and looked at meanwhile: one question at a time, the gateway refuses a second one under the same
    // number.
    world.now += 2 * MINUTE;
    session.watchLive();
    const live = session.switchTo('live');
    world.now += 2 * MINUTE;
    session.watchLive();
    await settle();
    expect(events).toEqual([]);
    answered.open();
    expect(await live).toEqual({ switching: 'live' });
    await settle();
    expect(world.asked).toBe(1);
    expect(events).toEqual(['stop 2', 'start live 3', 'remember live']);
    expect(session.mode()).toBe('live');
  });

  it('follows the last pick while the live account is being asked', async () => {
    const { session, events, world } = await onPaper();
    const answered = gate();
    world.asking = answered.closed;
    const live = session.switchTo('live');
    await session.switchTo('paper', true);
    await settle();
    events.length = 0;
    answered.open();
    expect(await live).toEqual({ error: 'Account switch already under way.' });
    await settle();
    expect([session.mode(), events]).toEqual(['paper', []]);
  });

  it('closes the live session too when the trader leaves the paper account for the Simulation', async () => {
    const { session, events } = await onPaper();
    events.length = 0;
    await session.switchTo('sim');
    await settle();
    expect(session.mode()).toBe('sim');
    expect(events).toEqual(['stop 2', 'close live', 'start sim 3', 'remember sim']);
    expect(session.outage()).toEqual({});
  });

  it('stays on the live account while the paper one does not open, and tries again every five minutes', async () => {
    const refuse = new Map<AccountChoice, Error>([['paper', new Error('IB Gateway unreachable')]]);
    const { session, events, world, cutOff, pass } = await onLive({ refuse });
    cutOff.add('live');
    await pass(6 * MINUTE);
    expect(session.mode()).toBe('live');
    const { paperAt } = session.outage();
    expect(paperAt).toBeGreaterThan(world.now);
    // Nobody asked for the paper account: no failure is told to a page that switches.
    expect(session.state()).toEqual({ switching: null, failure: null });
    refuse.clear();
    await pass(paperAt! - world.now + LOOK_MS);
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['stop 1', 'start paper 2']);
  });

  it('does not move to a paper account cut off too', async () => {
    const lost = new Set([2]);
    const { session, events, cutOff, pass } = await onLive({ lost });
    cutOff.add('live');
    await pass(6 * MINUTE);
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['discard 2']);
    await pass(5 * MINUTE);
    expect(session.mode()).toBe('paper');
  });

  it('gives the paper account up when the live one is back before it opens, and says meanwhile that it opens', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const paper = gate();
    held.set('paper', paper.closed);
    const { session, events, cutOff, pass } = await onLive({ held });
    cutOff.add('live');
    await pass(6 * MINUTE);
    expect(session.outage()).toEqual({ paperAt: null });
    expect(session.state().switching).toBeNull();
    cutOff.delete('live');
    await pass(LOOK_MS);
    expect(session.outage()).toEqual({});
    paper.open();
    await settle();
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['discard 2']);
  });

  it('gives it up too when the live account is back just as it opens, before anyone has looked', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const paper = gate();
    held.set('paper', paper.closed);
    const { session, events, cutOff, pass } = await onLive({ held });
    cutOff.add('live');
    await pass(6 * MINUTE);
    cutOff.delete('live');
    paper.open();
    await settle();
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['discard 2']);
  });

  it('takes the paper account for the trader’s own when they pick it while it opens', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const paper = gate();
    held.set('paper', paper.closed);
    const { session, events, cutOff, pass } = await onLive({ held });
    cutOff.add('live');
    await pass(6 * MINUTE);
    const picked = session.switchTo('paper');
    paper.open();
    await picked;
    await settle();
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['stop 1', 'close live', 'start paper 2', 'remember paper']);
    expect(session.outage()).toEqual({});
  });

  it('leaves a live account the trader logged out of where it is', async () => {
    const { session, pass } = await onLive();
    await session.logout();
    await pass(20 * MINUTE);
    expect(session.mode()).toBe('live');
    expect(session.outage()).toEqual({});
  });

  it('waits while a login window is open, then five minutes more once it is closed', async () => {
    const refuse = new Map<AccountChoice, Error>();
    const { session, cutOff, pass } = await onLive({ refuse });
    cutOff.add('live');
    refuse.set('live', new NeedsLogin('not connected'));
    await pass(MINUTE);
    await session.switchTo('live');
    for (let asked = 0; asked < 10; asked += 1) {
      await session.askLive(PAGE);
      await pass(MINUTE);
    }
    expect(session.mode()).toBe('live');
    expect(session.outage()).toEqual({});
    session.giveUpLive(PAGE);
    await pass(4 * MINUTE);
    expect(session.mode()).toBe('live');
    await pass(2 * MINUTE);
    expect(session.mode()).toBe('paper');
  });

  it('says the same after a start where the live account did not open, not on an account the trader chose', async () => {
    const { session } = sessionOver({ refuse: new Map<AccountChoice, Error>([['live', new NeedsLogin('not connected')]]) });
    await session.open('live');
    expect(session.mode()).toBe('paper');
    expect(session.outage()).toEqual({ standIn: 'cut' });
    const chosen = sessionOver();
    await chosen.session.open('paper');
    expect(chosen.session.outage()).toEqual({});
  });

  it('tells its listeners each change, and nothing in between', async () => {
    const { session, cutOff, pass } = await onLive();
    const told: unknown[] = [];
    const stop = session.onOutage(() => told.push(session.outage()));
    await pass(MINUTE);
    expect(told).toEqual([]);
    cutOff.add('live');
    await pass(MINUTE);
    expect(told).toHaveLength(1);
    stop();
    cutOff.delete('live');
    await pass(LOOK_MS);
    expect(told).toHaveLength(1);
  });
});
