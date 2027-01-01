// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import { isIncognito, setIncognito } from '../incognito.ts';
import { DataSourcesForm } from '../settings/DataSourcesForm.tsx';
import { setThemeChoice } from '../theme.ts';
import { NoAccount, OnboardingSteps, SetupScreen } from './Onboarding.tsx';

type Call = { url: string; method: string; body: unknown };
// The engine as the page sees it: an answer per method and path (a login window's id left out), every call kept.
function engine(answers: Record<string, (body: unknown) => Response>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (asked: string, init?: RequestInit) => {
      const url = asked.startsWith(`${API.liveLogin}/`) ? API.liveLogin : asked;
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ url, method, body });
      const answer = answers[`${method} ${url}`];
      return answer ? answer(body) : new Response(JSON.stringify({ error: 'none' }), { status: 404 });
    }),
  );
  return calls;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noContent = () => new Response(null, { status: 204 });
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe('the desk’s first opening', () => {
  it('welcomes, then creates the one account, its two passwords matching, and opens the steps after it', async () => {
    const calls = engine({ [`POST ${API.setup}`]: noContent, [`PUT ${API.prefs}/onboarding`]: noContent });
    const created = vi.fn();
    // Kept by this browser from a desk made before at the same address: a new one starts without it.
    setThemeChoice('light');
    setIncognito(true);
    localStorage.setItem('flight-desk:plans', '{"SAP":{}}');
    render(<SetupScreen onCreated={created} />);
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get started' }));

    type('First name', 'Ada');
    type(/^Password/, 'a password');
    type('Confirm the password', 'another');
    fireEvent.submit(screen.getByRole('button', { name: 'Create my account' }).closest('form')!);
    expect(screen.getByRole('alert').textContent).toBe('The two passwords differ.');
    expect(calls).toEqual([]);

    type('Confirm the password', 'a password');
    fireEvent.submit(screen.getByRole('button', { name: 'Create my account' }).closest('form')!);
    await settle();
    expect(calls.find((call) => call.url === API.setup)?.body).toEqual({ name: 'Ada', password: 'a password' });
    // The next steps waiting, for this browser and the engine.
    expect(calls.find((call) => call.url === `${API.prefs}/onboarding`)?.body).toEqual({ step: 'broker' });
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'broker' });
    expect(created).toHaveBeenCalledOnce();
    expect([document.documentElement.dataset.theme, isIncognito(), localStorage.getItem('flight-desk:plans')]).toEqual(['dark', false, null]);
  });

  it('says the engine’s refusal', async () => {
    engine({ [`POST ${API.setup}`]: () => json({ error: 'The desk’s account already exists: log in.' }, 409) });
    render(<SetupScreen onCreated={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Get started' }));
    type('First name', 'Eve');
    type(/^Password/, 'a password');
    type('Confirm the password', 'a password');
    fireEvent.submit(screen.getByRole('button', { name: 'Create my account' }).closest('form')!);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('The desk’s account already exists: log in.');
  });

  it('sets the limits changed, with their reason, then moves on; a desk set up before shows no step', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'limits' }));
    const changed = { ...DEFAULT_LIMIT_CONFIG, limits: { ...DEFAULT_LIMIT_CONFIG.limits, TRADE_RISK_PCT: 0.5 } };
    const calls = engine({ [`PUT ${API.limits}`]: () => json(changed), [`PUT ${API.prefs}/onboarding`]: noContent });
    const onChanged = vi.fn();
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={onChanged} />);
    expect(screen.getByRole('heading', { name: 'Your risk limits' })).toBeTruthy();
    // Shown as the desk writes numbers; a value that is none stops at once, nothing sent.
    expect((screen.getByLabelText('Day loss if stopped out') as HTMLInputElement).value).toBe('1.5');
    type('Risk on this trade', 'a');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert').textContent).toBe('Risk on this trade: invalid value.');
    type('Risk on this trade', '0.5');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await settle();
    // The one limit changed, and none of the others.
    expect(calls.filter((call) => call.url === API.limits).map((call) => call.body)).toEqual([{ kind: 'TRADE_RISK_PCT', value: 0.5, reason: "Set at the desk's setup." }]);
    expect(onChanged).toHaveBeenCalledWith(changed);
    expect(screen.getByRole('heading', { name: 'Data, Hermes and alerts' })).toBeTruthy();
    cleanup();

    localStorage.clear();
    engine({});
    const { container } = render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(container.innerHTML).toBe('');
  });
});

describe('the optional data sources', () => {
  const off = { news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } };
  const on = { news: { configured: true, state: 'live', problem: null }, fundamentals: { configured: false } };
  const simCard = () => screen.getByRole('radio', { name: /^Simulation/ }) as HTMLButtonElement;

  const at = (step: string) => localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step }));
  const press = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await settle();
  };

  it('asks Alpaca’s keys of who picks the Simulation, and opens it once they are taken', async () => {
    at('broker');
    let keys = off;
    let refused = true;
    const calls = engine({
      [`GET ${API.dataSettings}`]: () => json(keys),
      [`PUT ${API.dataSettings}`]: () => (refused ? json({ error: 'Alpaca refuses these keys.' }, 422) : json((keys = on))),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: 'paper' }),
      [`POST ${API.accountSwitch}`]: () => json({ switching: 'sim' }, 202),
      [`PUT ${API.prefs}/onboarding`]: noContent,
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    // The paper account is open: the step can go on. Another picked, its own button takes the place of Continue.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
    expect(simCard().textContent).toContain('Needs free Alpaca keys.');
    fireEvent.click(simCard());
    await settle();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    // Left empty: nothing asked of the engine.
    await press('Open the Simulation');
    expect(calls.some((call) => call.method !== 'GET' && call.url !== `${API.prefs}/onboarding`)).toBe(false);
    expect(simCard().getAttribute('aria-checked')).toBe('true');
    // The id is no secret: read back as typed. The secret stays hidden.
    expect(['Key ID', 'Secret Key'].map((label) => (screen.getByLabelText(label) as HTMLInputElement).type)).toEqual(['text', 'password']);
    type('Key ID', 'PKTESTKEY0001');
    type('Secret Key', 'secretsecret0001');
    await press('Open the Simulation');
    expect(screen.getByRole('alert').textContent).toBe('Alpaca refuses these keys.');
    expect(calls.some((call) => call.url === API.accountSwitch)).toBe(false);
    refused = false;
    // Enter in the form presses the step's button.
    fireEvent.submit(screen.getByRole('form', { name: 'Alpaca keys' }));
    await settle();
    expect(calls.filter((call) => call.url === API.dataSettings && call.method === 'PUT').at(-1)?.body).toEqual({ alpaca: { key: 'PKTESTKEY0001', secret: 'secretsecret0001' } });
    expect(calls.find((call) => call.url === API.accountSwitch)?.body).toEqual({ mode: 'sim', confirmLive: false });
    expect((screen.getByRole('button', { name: 'Opening…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.body.innerHTML).not.toContain('secretsecret0001');
  });

  it.each([['on IBKR, for the news', off, true], ['given for the Simulation, never again', on, false]])('asks Alpaca’s keys among the options: %s', async (_, keys, asked) => {
    at('data');
    engine({ [`GET ${API.dataSettings}`]: () => json(keys) });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    await settle();
    expect(screen.getByRole('form', { name: 'Fundamentals (Eulerpool)' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Alpaca: US prices and news' }) !== null).toBe(asked);
  });

  it('asks each key, says what it adds, sends it once and never shows it again; the rest of the page learns it', async () => {
    const on = { ...off, fundamentals: { configured: true } };
    const calls = engine({ [`GET ${API.dataSettings}`]: () => json(off), [`PUT ${API.dataSettings}`]: () => json(on) });
    const told = vi.fn();
    window.addEventListener('desk:data-sources', told);
    render(<DataSourcesForm />);
    await settle();
    const eulerpool = screen.getByRole('form', { name: 'Fundamentals (Eulerpool)' });
    expect(eulerpool.textContent).toContain('Hermes’ fundamental analysis, ratios and margins on the chart, earnings, dividend and split dates, and earnings alerts.');
    expect(eulerpool.textContent).toContain('Off');
    type('API key', 'eulerpool-key-0001');
    fireEvent.submit(eulerpool);
    await settle();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ eulerpool: 'eulerpool-key-0001' });
    expect(eulerpool.textContent).toContain('On');
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(document.body.innerHTML).not.toContain('eulerpool-key-0001');
    expect(told).toHaveBeenCalledOnce();
    window.removeEventListener('desk:data-sources', told);
  });

});

describe('the desk with no account open', () => {
  const noKeys = { news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } };
  const shut = { [`GET ${API.dataSettings}`]: () => json(noKeys), [`GET ${API.session}`]: () => json({ authenticated: true, mode: null, name: 'Ada' }) };
  const heading = (name: string) => screen.getByRole('heading', { name });
  const press = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await settle();
  };

  it.each(['broker', 'limits'])('walks a desk just set up from its broker (at %s): every card answers, nothing else asks for an account', async (step) => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step }));
    engine({ ...shut, [`PUT ${API.prefs}/onboarding`]: noContent });
    render(<NoAccount failure="IB Gateway unreachable on ib-gateway:4004." />);
    await settle();
    expect(heading('Your broker')).toBeTruthy();
    expect(screen.getAllByRole('radio').map((card) => (card as HTMLButtonElement).disabled)).toEqual([false, false, false]);
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.body.textContent).not.toMatch(/No account|ib-gateway:4004/);
    // Going on is picking one: no button that would do nothing.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Back']);
    for (const [card, button] of [[/^IBKR Demo account/, 'Open the demo account'], [/^IBKR Live account/, 'Open the live account'], [/^Simulation/, 'Open the Simulation']] as const) {
      fireEvent.click(screen.getByRole('radio', { name: card }));
      expect(screen.getAllByRole('button').map((each) => each.textContent).filter((text) => text !== 'Save')).toEqual(['Back', button]);
    }
  });

  it('goes back from the broker to the account, its name to correct, then to the welcome, and forward again', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    let wrong = true;
    const calls = engine({ ...shut, [`PUT ${API.prefs}/onboarding`]: noContent, [`PUT ${API.deskAccount}`]: (body) => ((body as { password?: string }).password && wrong ? json({ error: 'Wrong current password.' }, 422) : noContent()) });
    render(<NoAccount failure={null} />);
    await settle();
    await press('Back');
    await press('Back');
    expect(heading('Welcome')).toBeTruthy();
    await press('Get started');
    expect((screen.getByLabelText('First name') as HTMLInputElement).value).toBe('Ada');
    // The password kept unless a new one is typed, which asks for the current one.
    expect(screen.queryByLabelText('Current password')).toBeNull();
    type('First name', 'Grace');
    type(/^New password/, 'another password');
    type('Confirm the password', 'another password');
    type('Current password', 'not this one');
    const submit = async () => {
      fireEvent.submit(screen.getByRole('button', { name: 'Continue' }).closest('form')!);
      await settle();
    };
    await submit();
    expect(screen.getByRole('alert').textContent).toBe('Wrong current password.');
    wrong = false;
    type('Current password', 'a password');
    await submit();
    expect(calls.filter((call) => call.url === API.deskAccount).at(-1)?.body).toEqual({ name: 'Grace', password: 'another password', current: 'a password' });
    expect(heading('Your broker')).toBeTruthy();
    await press('Back');
    await submit();
    expect(calls.filter((call) => call.url === API.deskAccount).at(-1)?.body).toEqual({ name: 'Ada' });
  });

  it('opens the live account from its card, through IB Gateway’s login window', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    let loggedIn = false;
    const needsLogin = () => json({ error: 'Live account not connected.', needsLogin: true }, 409);
    const calls = engine({
      ...shut,
      [`PUT ${API.prefs}/onboarding`]: noContent,
      [`POST ${API.accountSwitch}`]: () => (loggedIn ? json({ switching: 'live' }, 202) : needsLogin()),
      [`POST ${API.liveLogin}`]: () => (loggedIn ? json({ ready: true }) : needsLogin()),
      [`DELETE ${API.liveLogin}`]: noContent,
    });
    render(<NoAccount failure={null} />);
    await settle();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('radio', { name: /^IBKR Live account/ }));
    // Real money: the card alone asks nothing of the engine.
    expect(calls.some((call) => call.url === API.accountSwitch)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open the live account' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    const window = () => screen.queryByRole('heading', { name: 'Live account login', hidden: true });
    expect(window()).toBeTruthy();
    // Closed as IBKR lets the trader in: nothing opens, and the step is still there to pick from.
    loggedIn = true;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(window()).toBeNull();
    expect(calls.filter((call) => call.url === API.liveLogin && call.method !== 'GET').map((call) => call.method)).toEqual(['DELETE']);
    expect(calls.filter((call) => call.url === API.accountSwitch)).toHaveLength(1);
    loggedIn = false;
    fireEvent.click(screen.getByRole('button', { name: 'Open the live account' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(window()).toBeTruthy();
    loggedIn = true;
    await act(() => vi.advanceTimersByTimeAsync(3_500));
    expect(calls.filter((call) => call.url === API.accountSwitch).map((call) => call.body)).toEqual(Array(3).fill({ mode: 'live', confirmLive: true }));
    expect(window()).toBeNull();
    // Open: the steps go on from the limits.
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(calls.findLast((call) => call.url === `${API.prefs}/onboarding`)?.body).toEqual({ step: 'limits' });
  });

  it('brings the live account’s login window back when the page is loaded again', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    const needsLogin = () => json({ error: 'Live account not connected.', needsLogin: true }, 409);
    engine({ ...shut, [`POST ${API.accountSwitch}`]: needsLogin, [`POST ${API.liveLogin}`]: needsLogin, [`DELETE ${API.liveLogin}`]: noContent });
    render(<NoAccount failure={null} />);
    await settle();
    const window = () => screen.queryByRole('heading', { name: 'Live account login', hidden: true });
    fireEvent.click(screen.getByRole('radio', { name: /^IBKR Live account/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open the live account' }));
    await vi.waitFor(() => expect(window()).toBeTruthy());
    const kept = Object.entries(sessionStorage);
    cleanup();
    for (const [key, value] of kept) sessionStorage.setItem(key, value);
    render(<NoAccount failure={null} />);
    await settle();
    expect(window()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    cleanup();
    render(<NoAccount failure={null} />);
    await settle();
    expect(window()).toBeNull();
  });

  it('on a desk set up before, says why none opened, with the same choice', async () => {
    engine({ ...shut });
    render(<NoAccount failure="Demo account: IB Gateway unreachable on 127.0.0.1:4002." />);
    await settle();
    expect(heading('No account open')).toBeTruthy();
    expect(document.body.textContent).toContain('IB Gateway unreachable on 127.0.0.1:4002.');
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.queryByRole('form')).toBeNull();
  });
});

describe('the desk run whole by Docker Compose', () => {
  const stack = (ibkr: object, hermes: object = {}) => ({ ibkr: { configured: false, login: null, state: 'ready', error: null, ...ibkr }, hermes: { configured: false, otherModel: null, state: 'ready', error: null, ...hermes } });
  const session = { authenticated: true, mode: 'sim' };

  it('opens the demo account once IBKR has taken its login, the password kept as typed and never shown again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    let asked = stack({});
    const calls = engine({
      [`GET ${API.session}`]: () => json(session),
      [`GET ${API.stackSettings}`]: () => json(asked),
      [`PUT ${API.stackIbkr}`]: () => json((asked = stack({ configured: true, login: 'ada42', state: 'applying' }))),
      [`POST ${API.accountSwitch}`]: () => json({ switching: 'paper' }, 202),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    const paper = screen.getByRole('radio', { name: /demo/i }) as HTMLButtonElement;
    expect(paper.textContent).toContain('Needs your IBKR demo login.');
    expect(screen.queryByRole('form', { name: 'IBKR demo account' })).toBeNull();
    fireEvent.click(paper);
    type('Username', 'ada42');
    type('Password', ' pass word ');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await settle();
    expect(calls.find((call) => call.url === API.stackIbkr)?.body).toEqual({ login: 'ada42', password: ' pass word ' });
    // Followed until IBKR answers.
    expect((screen.getByRole('button', { name: 'Logging in…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('form', { name: 'IBKR demo account' }).textContent).toContain('Logging in, a minute or two…');
    asked = stack({ configured: true, login: 'ada42' });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    // Taken: the account opens by itself, no second click.
    expect(calls.find((call) => call.url === API.accountSwitch)?.body).toEqual({ mode: 'paper', confirmLive: false });
    expect(screen.getByRole('button', { name: 'Opening…' })).toBeTruthy();
    // The login is kept, which does not say the account is open.
    expect(screen.getByRole('form', { name: 'IBKR demo account' }).textContent).toMatch(/Saved.*Username: ada42/);
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(document.body.innerHTML).not.toContain('pass word');
  });

  it('asks again for a login kept but in use elsewhere, and says so', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    engine({
      [`GET ${API.stackSettings}`]: () => json(stack({ configured: true, login: 'ada42', state: 'failed', error: 'Already logged in elsewhere.' })),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: null, switching: null }),
    });
    render(<NoAccount failure="Demo account: IB Gateway unreachable." />);
    await settle();
    expect(screen.getByRole('radio', { name: /^IBKR Demo account/ }).getAttribute('aria-checked')).toBe('true');
    const card = screen.getByRole('form', { name: 'IBKR demo account' });
    expect(card.textContent).not.toMatch(/On|Saved/);
    expect(screen.getByRole('alert').textContent).toBe('Already logged in elsewhere.');
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeTruthy();
  });

  it('leaves the account open alone when a login found under way is taken', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let asked = stack({ configured: true, login: 'ada42', state: 'applying' });
    const calls = engine({ [`GET ${API.session}`]: () => json(session), [`GET ${API.stackSettings}`]: () => json(asked) });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByRole('radio', { name: /^Simulation/ }).getAttribute('aria-checked')).toBe('true');
    asked = stack({ configured: true, login: 'ada42' });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(calls.some((call) => call.url === API.accountSwitch)).toBe(false);
  });

  it('waits as long as the engine for an account slow to open, then says why it did not', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    let session: object = { authenticated: true, mode: null, switching: null, failure: 'No account opened at start.' };
    engine({
      [`GET ${API.stackSettings}`]: () => json(stack({ configured: true, login: 'ada42' })),
      [`GET ${API.session}`]: () => json(session),
      [`POST ${API.accountSwitch}`]: () => json((session = { ...session, switching: 'paper', failure: null }), 202),
    });
    render(<NoAccount failure={null} />);
    await settle();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('radio', { name: /^IBKR Demo account/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open the demo account' }));
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(screen.getByText('Opening…')).toBeTruthy();
    session = { ...session, switching: null, failure: 'IB Gateway is not answering.' };
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole('alert').textContent).toBe('IB Gateway is not answering.');
    expect(screen.queryByText('Opening…')).toBeNull();
  });

  it('asks the login again when IBKR refuses it, says why and keeps the username, the password alone to type', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const refused = stack({ state: 'failed', error: 'IBKR refuses this login.' });
    let asked = refused;
    const calls = engine({
      [`GET ${API.session}`]: () => json(session),
      [`GET ${API.stackSettings}`]: () => json(asked),
      [`PUT ${API.stackIbkr}`]: () => json((asked = stack({ configured: true, login: 'ada42', state: 'applying' }))),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('IBKR refuses this login.');
    type('Username', 'ada42');
    type('Password', 'another');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await settle();
    expect(calls.some((call) => call.url === API.stackIbkr)).toBe(true);
    expect(screen.getByRole('heading', { name: 'Your broker' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    asked = refused;
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByRole('alert').textContent).toBe('IBKR refuses this login.');
    expect(['Username', 'Password'].map((label) => (screen.getByLabelText(label) as HTMLInputElement).value)).toEqual(['ada42', '']);
    expect(calls.some((call) => call.url === API.accountSwitch)).toBe(false);
  });

  it.each([
    ['no key given', {}, null, 'No key'],
    ['a key given a moment ago', { configured: true, state: 'applying' }, 1, 'Ready in a few minutes'],
    ['a key given, Hermes not heard yet', { configured: true }, null, 'Ready in a few minutes'],
    ['Hermes there', { configured: true }, 1, 'Connected'],
    ['his setup failed', { configured: true, state: 'failed', error: 'no' }, 1, 'Failed: Settings › Hermes'],
  ])('says where Hermes stands on the summary: %s', async (_, hermes, lastCallAt, said) => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'ready' }));
    engine({ [`GET ${API.session}`]: () => json({ ...session, name: 'Ada' }), [`GET ${API.stackSettings}`]: () => json(stack({}, hermes)), [`GET ${API.hermesSettings}`]: () => json({ mcp: { status: { lastCallAt } } }) });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByText('Hermes', { selector: 'dt' }).nextSibling!.textContent).toBe(said);
  });

  it('gives Hermes his Claude key, and says while he takes it', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'data' }));
    const calls = engine({
      [`GET ${API.dataSettings}`]: () => json({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } }),
      [`GET ${API.hermesSettings}`]: () => json({ mcp: { status: { lastCallAt: null } } }),
      [`GET ${API.stackSettings}`]: () => json(stack({})),
      [`PUT ${API.stackHermes}`]: () => json(stack({}, { configured: true, state: 'applying' })),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(document.body.textContent).not.toContain('./setup.sh');
    const model = screen.getByRole('form', { name: 'Hermes, the AI assistant' });
    expect([...model.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['Get a key', 'Claim your monthly API credits']);
    fireEvent.change(model.querySelector('input')!, { target: { value: ' sk-ant-api03-abcdefghij ' } });
    fireEvent.submit(model);
    await settle();
    expect(calls.find((call) => call.url === API.stackHermes)?.body).toEqual({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    expect(model.textContent).toContain('Hermes is restarting, a few minutes…');
  });

  it('says every key refused at once, each on its card, and stays on the step', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'data' }));
    engine({
      [`GET ${API.dataSettings}`]: () => json({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } }),
      [`GET ${API.hermesSettings}`]: () => json({ mcp: { status: { lastCallAt: null } } }),
      [`GET ${API.stackSettings}`]: () => json(stack({})),
      [`PUT ${API.dataSettings}`]: () => json({ error: 'Eulerpool refuses this key.' }, 422),
      [`PUT ${API.stackHermes}`]: () => json({ error: 'Anthropic refuses this key.' }, 422),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    const eulerpool = screen.getByRole('form', { name: 'Fundamentals (Eulerpool)' });
    const claude = screen.getByRole('form', { name: 'Hermes, the AI assistant' });
    for (const card of [eulerpool, claude]) fireEvent.change(card.querySelector('input')!, { target: { value: 'not-the-right-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await settle();
    await settle();
    expect([eulerpool.textContent, claude.textContent]).toEqual([expect.stringContaining('Eulerpool refuses this key.'), expect.stringContaining('Anthropic refuses this key.')]);
    expect(screen.getByRole('heading', { name: 'Data, Hermes and alerts' })).toBeTruthy();
  });
});
