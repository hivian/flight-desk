import { describe, expect, it, vi } from 'vitest';
import type { AccountChoice } from '../../shared/schemas.ts';
import { createAccountSession, NeedsLogin, type Running } from './account-session.ts';

type Prepared = { mode: AccountChoice; id: number };

// A session over scripted accounts: `refuse` lists the modes prepare fails on, `failStart` those that fail to start,
// `held` those whose connection waits until its gate opens (IBKR cut from its servers).
function sessionOver({ refuse = new Map<AccountChoice, Error>(), failStart = new Set<number>(), cutOff = new Set<AccountChoice>(), held = new Map<AccountChoice, Promise<void>>() } = {}) {
  let next = 0;
  const events: string[] = [];
  const session = createAccountSession<Prepared>({
    prepare: async (mode) => {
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
    closeSession: async (mode) => void events.push(`close ${mode}`),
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
    const { session, events } = sessionOver({ refuse: new Map([['live', new NeedsLogin('pas connecté')]]) });
    await session.open('live');
    expect(session.mode()).toBe('paper');
    expect(events).toEqual(['start paper 1']);
  });

  it('asks for the login window when the live gateway waits for it, and leaves the desk where it was', async () => {
    const { session } = sessionOver({ refuse: new Map([['live', new NeedsLogin('pas connecté')]]) });
    await session.open('paper');
    expect(await session.switchTo('live')).toEqual({ error: 'pas connecté', needsLogin: true });
    expect(session.mode()).toBe('paper');
  });

  it('switches after the answer left, refusing a second switch meanwhile', async () => {
    const { session, events } = sessionOver();
    await session.open('paper');
    expect(await session.switchTo('live')).toEqual({ switching: 'live' });
    expect(await session.switchTo('paper')).toEqual({ error: 'Changement de compte déjà en cours.', busy: true });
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
    expect(await session.logout()).toEqual({ error: 'Aucune session IBKR à fermer.' });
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
    refuse.set('live', new NeedsLogin('pas connecté'));
    expect(await session.switchTo('live')).toEqual({ error: 'pas connecté', needsLogin: true });
    expect(session.loggedOut()).toBe(true);
    // Asked again while it restarts: no second close.
    expect(await session.switchTo('live')).toEqual({ error: 'pas connecté', needsLogin: true });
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
    const refuse = new Map<AccountChoice, Error>([['paper', new Error('IB Gateway injoignable.')]]);
    const { session } = sessionOver({ refuse, held: new Map([['paper', paper.closed]]) });
    await session.open('sim');
    expect(await session.switchTo('paper')).toEqual({ switching: 'paper' });
    paper.open();
    await settle();
    expect(session.state()).toEqual({ switching: null, failure: 'IB Gateway injoignable.' });
    expect(session.mode()).toBe('sim');
  });

  it('starts on the Simulation when paper does not open, or not in time, rather than stopping the engine', async () => {
    const refused = sessionOver({ refuse: new Map([['paper', new Error('IB Gateway injoignable.')]]) });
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
      ['paper', new Error('IB Gateway injoignable.')],
      ['sim', new Error('Clés Alpaca absentes.')],
    ]);
    const { session, events } = sessionOver({ refuse });
    await session.open('paper');
    expect(session.mode()).toBeNull();
    expect(session.state()).toEqual({ switching: null, failure: 'Compte démo : IB Gateway injoignable.\nSimulation : Clés Alpaca absentes.' });
    expect(events).toEqual(['idle']);
    // No IBKR session to close with no account open.
    expect(await session.logout()).toEqual({ error: 'Aucune session IBKR à fermer.' });
    // Still refused: the page says why, the desk stays without account.
    expect(await session.switchTo('sim')).toEqual({ error: 'Clés Alpaca absentes.' });
    expect(session.mode()).toBeNull();
    // The keys given: the Simulation opens in its place.
    refuse.delete('sim');
    expect(await session.switchTo('sim')).toEqual({ switching: 'sim' });
    await settle();
    expect(session.mode()).toBe('sim');
    expect(events).toEqual(['idle', 'stop idle', 'start sim 1', 'remember sim']);
  });

  it('tries paper after a Simulation chosen that no longer opens', async () => {
    const { session, events } = sessionOver({ refuse: new Map([['sim', new Error('Clés Alpaca absentes.')]]) });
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
      closeSession: async () => {
        throw new Error('IB Gateway ne répond pas');
      },
      remember: () => undefined,
      swapDelayMs: 0,
      answerWithinMs: ANSWER_MS,
    chosenWithinMs: CHOSEN_MS,
      log: () => undefined,
    });
    await session.open('paper');
    expect(await session.logout()).toEqual({ error: 'IB Gateway ne répond pas' });
    expect(dropBroker).not.toHaveBeenCalled();
  });
});
