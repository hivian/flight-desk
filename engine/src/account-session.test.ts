import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountChoice } from '../../shared/schemas.ts';
import { createAccountSession, NeedsLogin, type Running } from './account-session.ts';

type Prepared = { mode: AccountChoice; id: number };

// A session over scripted accounts: `refuse` lists the modes prepare fails on, `failStart` those that fail to start,
// `held` those whose connection waits until its gate opens (IBKR cut from its servers), `lost` the connections gone since
// they opened; `closes`: how long the live gateway takes to close its session; `serving`: the modes whose server answers
// while their start still waits for its gate; `world`: the time, whether the live gateway answers when it is asked, once
// `asking` lets it, and how many times it was; whether the demo one does; Alpaca's answer, once `checking` lets it.
type World = { now: number; liveAnswers: boolean; paperAnswers?: boolean; asking?: Promise<void>; asked?: number; checking?: Promise<void> };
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
    ibkrAnswers: async (mode) => {
      if (mode === 'paper') return world.paperAnswers ?? false;
      world.asked = (world.asked ?? 0) + 1;
      await world.asking;
      return world.liveAnswers;
    },
    checkSimulation: async () => {
      await world.checking;
      const refused = refuse.get('sim');
      if (refused) throw refused;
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
      ibkrAnswers: async () => false,
      checkSimulation: async () => undefined,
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
    expect(session.state()).toEqual({ switching: null, failure: 'Demo account: IB Gateway unreachable.\nSimulation: No Alpaca keys.' });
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
      ibkrAnswers: async () => false,
      checkSimulation: async () => undefined,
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
    { from: 'the demo account', mode: 'paper', start: (session) => session.open('paper') },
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
  const NO_KEYS = 'The Simulation needs free Alpaca keys.';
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

  // The demo account not to be had either, and the Simulation opened.
  async function onSim(options: Parameters<typeof sessionOver>[0] = {}) {
    const refuse = new Map<AccountChoice, Error>([['paper', new Error('IB Gateway unreachable')]]);
    const desk = await onLive({ refuse, ...options });
    desk.cutOff.add('live');
    await desk.pass(6 * MINUTE);
    expect(desk.session.mode()).toBe('sim');
    return { ...desk, refuse };
  }

  it('opens the demo account after five minutes, the time told before, its session and the live choice kept', async () => {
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

  it('keeps the demo account for good once the trader picks it, the live session closed', async () => {
    const { session, events, pass } = await onPaper();
    events.length = 0;
    expect(await session.switchTo('paper', true)).toEqual({ switching: 'paper' });
    await settle();
    expect(events).toEqual(['remember paper', 'close live']);
    expect(session.outage()).toEqual({});
    await pass(10 * MINUTE);
    expect(session.mode()).toBe('paper');
  });

  it('opens nothing in the live account’s place while the trader reconnects it, the demo account already opening included', async () => {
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

  it('says the demo account stands in as soon as its server answers, before it has fully started', async () => {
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

  it('closes the live session too when the trader leaves the demo account for the Simulation', async () => {
    const { session, events } = await onPaper();
    events.length = 0;
    await session.switchTo('sim');
    await settle();
    expect(session.mode()).toBe('sim');
    expect(events).toEqual(['stop 2', 'close live', 'start sim 3', 'remember sim']);
    expect(session.outage()).toEqual({});
  });

  it('stays on the live account while neither the demo account nor the Simulation opens, says why, and tries again every five minutes, the demo account first', async () => {
    const refuse = new Map<AccountChoice, Error>([['paper', new Error('IB Gateway unreachable')], ['sim', new Error(NO_KEYS)]]);
    const { session, events, world, cutOff, pass } = await onLive({ refuse });
    cutOff.add('live');
    await pass(6 * MINUTE);
    expect(session.mode()).toBe('live');
    const { paperAt, noSim } = session.outage();
    expect(paperAt).toBeGreaterThan(world.now);
    expect(noSim).toBe(NO_KEYS);
    // Nobody asked for the paper account: no failure is told to a page that switches.
    expect(session.state()).toEqual({ switching: null, failure: null });
    refuse.clear();
    await pass(paperAt! - world.now + LOOK_MS);
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['stop 1', 'start paper 2']);
  });

  it('does not move to a demo account cut off too', async () => {
    const lost = new Set([2]);
    const refuse = new Map<AccountChoice, Error>([['sim', new Error(NO_KEYS)]]);
    const { session, events, cutOff, pass } = await onLive({ lost, refuse });
    cutOff.add('live');
    await pass(6 * MINUTE);
    expect(session.mode()).toBe('live');
    expect(events).toEqual(['discard 2']);
    await pass(5 * MINUTE);
    expect(session.mode()).toBe('paper');
  });

  it('gives the demo account up when the live one is back before it opens, and says meanwhile that it opens', async () => {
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

  it('takes the demo account for the trader’s own when they pick it while it opens', async () => {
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

  it('opens the Simulation at once when the demo account does not open either, both IBKR sessions and the live choice kept', async () => {
    const { session, events } = await onSim();
    expect(events).toEqual(['stop 1', 'start sim 2']);
    expect([session.outage(), session.state()]).toEqual([{ standIn: 'cut' }, { switching: null, failure: null }]);
    // Opened, but cut off from IBKR as well.
    const cutToo = await onLive({ lost: new Set([2]) });
    cutToo.cutOff.add('live');
    await cutToo.pass(6 * MINUTE);
    expect([cutToo.session.mode(), cutToo.events]).toEqual(['sim', ['discard 2', 'stop 1', 'start sim 3']]);
  });

  it('gives the demo account 75 seconds to open before the Simulation does, and closes it when it comes after', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const paper = gate();
    held.set('paper', paper.closed);
    const { session, events, cutOff, pass } = await onLive({ held });
    cutOff.add('live');
    await pass(5 * MINUTE + LOOK_MS);
    expect(session.outage()).toEqual({ paperAt: null });
    await pass(70_000);
    expect([session.mode(), session.outage()]).toEqual(['live', { paperAt: null }]);
    await pass(2 * LOOK_MS);
    expect([session.mode(), session.outage()]).toEqual(['sim', { standIn: 'cut' }]);
    paper.open();
    await settle();
    expect([session.mode(), events]).toEqual(['sim', ['stop 1', 'start sim 2', 'discard 3']]);
  });

  it('waits on for a demo account slow to open when there is no Simulation', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const paper = gate();
    held.set('paper', paper.closed);
    const { session, events, cutOff, pass } = await onLive({ held, refuse: new Map<AccountChoice, Error>([['sim', new Error(NO_KEYS)]]) });
    cutOff.add('live');
    await pass(9 * MINUTE);
    expect([session.mode(), session.outage()]).toEqual(['live', { paperAt: null, noSim: NO_KEYS }]);
    paper.open();
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['paper', { standIn: 'cut' }, ['stop 1', 'start paper 2']]);
  });

  // The demo account still opening after its 75 seconds, and the Simulation being tried meanwhile.
  async function onBothOpening(options: Parameters<typeof sessionOver>[0] = {}) {
    const [paper, sim] = [gate(), gate()];
    const desk = await onLive({ held: new Map<AccountChoice, Promise<void>>([['paper', paper.closed]]), refuse: new Map<AccountChoice, Error>([['sim', new Error(NO_KEYS)]]), ...options });
    desk.world.checking = sim.closed;
    desk.cutOff.add('live');
    await desk.pass(6.5 * MINUTE);
    expect([desk.session.mode(), desk.session.outage()]).toEqual(['live', { simAt: null }]);
    return { ...desk, paper, sim };
  }

  it('takes the demo account that arrives while the Simulation is still being tried, whatever comes of that one', async () => {
    const { session, events, paper, sim, pass } = await onBothOpening();
    paper.open();
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['paper', { standIn: 'cut' }, ['stop 1', 'start paper 2']]);
    sim.open();
    await settle();
    await pass(10 * MINUTE);
    expect([session.mode(), session.outage(), events]).toEqual(['paper', { standIn: 'cut' }, ['stop 1', 'start paper 2']]);
  });

  it('opens the Simulation all the same when the demo account arrives late and cut off', async () => {
    const { session, events, paper, sim } = await onBothOpening({ refuse: new Map<AccountChoice, Error>(), lost: new Set([2]) });
    paper.open();
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['live', { simAt: null }, ['discard 2']]);
    sim.open();
    await settle();
    expect([session.mode(), events]).toEqual(['sim', ['discard 2', 'stop 1', 'start sim 3']]);
  });

  it('says at once when it tries again, as long after as the cut, once the demo account came late and cut off and no Simulation opens', async () => {
    const { session, events, world, paper, sim, pass } = await onBothOpening({ lost: new Set([2, 3]) });
    paper.open();
    await settle();
    sim.open();
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['live', { paperAt: world.now + 5 * MINUTE, noSim: NO_KEYS }, ['discard 2']]);
    await pass(4 * MINUTE);
    expect(events).toEqual(['discard 2']);
    await pass(2 * MINUTE);
    expect(events).toEqual(['discard 2', 'discard 3']);
  });

  it('says of a Simulation too slow to open that it gave no answer', async () => {
    const { session, world, cutOff, pass } = await onLive({ refuse: new Map<AccountChoice, Error>([['paper', new Error('IB Gateway unreachable')]]) });
    world.checking = gate().closed;
    cutOff.add('live');
    await pass(7 * MINUTE);
    expect([session.mode(), session.outage().noSim]).toEqual(['live', 'No answer in 75 s.']);
  });

  it('makes the demo account the trader’s own when picked from the Simulation once the live one is back', async () => {
    const { session, events, world, refuse, pass } = await onSim();
    refuse.delete('paper');
    world.liveAnswers = true;
    await pass(MINUTE);
    expect(session.outage()).toEqual({ standIn: 'back' });
    events.length = 0;
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['paper', {}, ['stop 2', 'close live', 'start paper 3', 'remember paper']]);
  });

  it('opens the Simulation five minutes after the demo account standing in is cut off in turn, the time told before', async () => {
    const { session, events, world, cutOff, pass } = await onPaper();
    events.length = 0;
    cutOff.add('paper');
    await pass(MINUTE);
    const cutAt = world.now - MINUTE + LOOK_MS;
    expect(session.outage()).toEqual({ standIn: 'cut', simAt: cutAt + 5 * MINUTE });
    // A short cut moves nothing.
    cutOff.delete('paper');
    await pass(10 * MINUTE);
    expect([session.mode(), session.outage(), events]).toEqual(['paper', { standIn: 'cut' }, []]);
    cutOff.add('paper');
    await pass(5 * MINUTE);
    expect(session.mode()).toBe('paper');
    await pass(2 * LOOK_MS);
    expect([session.mode(), session.outage()]).toEqual(['sim', { standIn: 'cut' }]);
    expect(events).toEqual(['stop 2', 'start sim 3']);
  });

  it('leaves IBKR’s daily reset alone on the demo account standing in too', async () => {
    const { session, world, cutOff, pass } = await onPaper();
    world.now = Date.parse('2027-01-06T05:26:00Z');
    cutOff.add('paper');
    await pass(LOOK_MS);
    expect(session.outage().simAt).toBe(Date.parse('2027-01-06T06:50:00Z'));
    await pass(80 * MINUTE);
    expect(session.mode()).toBe('paper');
    await pass(5 * MINUTE);
    expect(session.mode()).toBe('sim');
  });

  it('moves no further once the live account answers again, the demo one cut off: the trader goes back', async () => {
    const { session, world, cutOff, pass } = await onPaper();
    cutOff.add('paper');
    await pass(MINUTE);
    expect(session.outage().simAt).toBeDefined();
    world.liveAnswers = true;
    await pass(20 * MINUTE);
    expect([session.mode(), session.outage()]).toEqual(['paper', { standIn: 'back' }]);
  });

  it('gives the Simulation up when the account cut off is back before it opens', async () => {
    for (const from of ['live', 'paper'] as const) {
      const held = new Map<AccountChoice, Promise<void>>();
      const sim = gate();
      held.set('sim', sim.closed);
      const refuse = new Map<AccountChoice, Error>();
      const { session, events, cutOff, pass } = await (from === 'live' ? onLive({ held, refuse }) : onPaper({ held, refuse }));
      refuse.set('paper', new Error('IB Gateway unreachable'));
      events.length = 0;
      cutOff.add(from);
      await pass(6 * MINUTE);
      expect(session.outage(), from).toMatchObject({ simAt: null });
      cutOff.delete(from);
      await pass(LOOK_MS);
      expect(session.outage(), from).toEqual(from === 'live' ? {} : { standIn: 'cut' });
      sim.open();
      await settle();
      expect([session.mode(), events], from).toEqual([from, [expect.stringMatching(/^discard /)]]);
    }
  });

  it('stays on the demo account standing in while the Simulation does not open, says why, and tries again every five minutes', async () => {
    const refuse = new Map<AccountChoice, Error>([['sim', new Error(NO_KEYS)]]);
    const { session, events, world, cutOff, pass } = await onPaper({ refuse });
    events.length = 0;
    cutOff.add('paper');
    await pass(6 * MINUTE);
    const { simAt, ...told } = session.outage();
    expect([session.mode(), told, events]).toEqual(['paper', { standIn: 'cut', noSim: NO_KEYS }, []]);
    expect(simAt).toBeGreaterThan(world.now);
    refuse.clear();
    await pass(simAt! - world.now + LOOK_MS);
    expect([session.mode(), session.outage()]).toEqual(['sim', { standIn: 'cut' }]);
  });

  it('says when the demo account answers again, and goes back to it on the trader’s pick alone, standing in for the live one again', async () => {
    const { session, events, world, refuse, pass } = await onSim();
    world.paperAnswers = true;
    refuse.clear();
    await pass(2 * MINUTE);
    expect(session.outage()).toEqual({ standIn: 'cut', paperBack: true });
    await pass(20 * MINUTE);
    expect(session.mode()).toBe('sim');
    events.length = 0;
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    await settle();
    // Neither « remember paper » nor « close live »: the live account is still the one chosen.
    expect([session.mode(), session.outage(), events]).toEqual(['paper', { standIn: 'cut' }, ['stop 2', 'start paper 3']]);
  });

  it('goes back from the Simulation to the live account on the trader’s pick, its session left as it was', async () => {
    const { session, events, world, cutOff, pass } = await onSim();
    world.liveAnswers = true;
    world.paperAnswers = true;
    cutOff.delete('live');
    await pass(20 * MINUTE);
    expect([session.mode(), session.outage()]).toEqual(['sim', { standIn: 'back', paperBack: true }]);
    events.length = 0;
    await session.switchTo('live');
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['live', {}, ['stop 2', 'start live 3', 'remember live']]);
  });

  it('keeps the Simulation for good once the trader says so, the live session closed', async () => {
    const { session, events } = await onSim();
    events.length = 0;
    expect(await session.switchTo('sim', true)).toEqual({ switching: 'sim' });
    await settle();
    expect([session.mode(), session.outage(), events]).toEqual(['sim', {}, ['remember sim', 'close live']]);
  });

  it('opens no Simulation in the place of the demo account while the trader reconnects it or logs it out', async () => {
    const held = new Map<AccountChoice, Promise<void>>();
    const sim = gate();
    held.set('sim', sim.closed);
    const { session, events, cutOff, pass } = await onPaper({ held });
    cutOff.add('paper');
    await pass(6 * MINUTE);
    events.length = 0;
    const paper = session.switchTo('paper');
    cutOff.delete('paper');
    sim.open();
    await paper;
    await settle();
    expect([session.mode(), session.outage()]).toEqual(['paper', { standIn: 'cut' }]);
    expect(events.filter((event) => event.startsWith('start'))).toEqual([expect.stringMatching(/^start paper/)]);
    await session.logout();
    await pass(20 * MINUTE);
    expect(session.mode()).toBe('paper');
  });

  it('announces no Simulation any more once the trader stays on the demo account, cut off', async () => {
    const { session, cutOff, pass } = await onPaper();
    cutOff.add('paper');
    await pass(MINUTE);
    expect(session.outage().simAt).toBeDefined();
    await session.switchTo('paper', true);
    expect(session.outage()).toEqual({});
    await pass(20 * MINUTE);
    expect([session.mode(), session.outage()]).toEqual(['paper', {}]);
  });

  it('opens nothing in the place of a demo account the trader chose, cut off', async () => {
    const { session, events, cutOff, pass } = await onLive();
    await session.switchTo('paper');
    await settle();
    events.length = 0;
    cutOff.add('paper');
    await pass(20 * MINUTE);
    expect([session.mode(), session.outage(), events]).toEqual(['paper', {}, []]);
  });

  it('says the demo account is back after a start where neither IBKR account opened', async () => {
    const world: World = { now: Date.parse('2027-01-05T13:00:00Z'), liveAnswers: false, paperAnswers: true };
    const { session } = sessionOver({ world, refuse: new Map<AccountChoice, Error>([['live', new NeedsLogin('not connected')], ['paper', new Error('IB Gateway unreachable')]]) });
    await session.open('live');
    expect([session.mode(), session.outage()]).toEqual(['sim', { standIn: 'cut' }]);
    session.watchLive();
    await settle();
    expect(session.outage()).toEqual({ standIn: 'cut', paperBack: true });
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
