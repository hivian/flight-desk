// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import { DataSourcesForm } from '../settings/DataSourcesForm.tsx';
import { NoAccount, OnboardingSteps, SetupScreen } from './Onboarding.tsx';

type Call = { url: string; method: string; body: unknown };
// The engine as the page sees it: an answer per method and path, every call kept.
function engine(answers: Record<string, (body: unknown) => Response>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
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
});

describe('the desk’s first opening', () => {
  it('welcomes, then creates the one account, its two passwords matching, and opens the steps after it', async () => {
    const calls = engine({ [`POST ${API.setup}`]: noContent, [`PUT ${API.prefs}/onboarding`]: noContent });
    const created = vi.fn();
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
    expect(calls.find((call) => call.url === `${API.prefs}/onboarding`)?.body).toEqual({ step: 'alpaca' });
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'alpaca' });
    expect(created).toHaveBeenCalledOnce();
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

  it('lets Alpaca\'s keys wait when left empty, saying where they go later; the Simulation then waits for them', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'alpaca' }));
    engine({ [`GET ${API.dataSettings}`]: () => json(off), [`GET ${API.session}`]: () => json({ authenticated: true, mode: 'paper' }), [`PUT ${API.prefs}/onboarding`]: noContent });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Alpaca keys' })).toBeTruthy();
    const step = screen.getByRole('region', { name: 'Alpaca keys' });
    expect(step.textContent).toContain('Optional');
    expect(step.textContent).toContain('Settings › Data');
    expect(step.textContent).toContain('The Simulation, a practice account on real US stock prices (15 minutes delayed), and the News tab, with Benzinga headlines on your positions and lists.');
    expect(step.textContent).toContain('The keys never reach the browser.');
    // One button on the step: Continue saves.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await settle();
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'broker' });
    expect(screen.getByRole('heading', { name: 'Your broker' })).toBeTruthy();
    expect(simCard().disabled).toBe(true);
    expect(simCard().textContent).toContain('Needs Alpaca’s free keys, one step back.');
  });

  it('takes Alpaca\'s keys with Continue, stays while one is missing or they are refused, then opens the Simulation to a pick', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'alpaca' }));
    let keys = off;
    let refused = true;
    const calls = engine({
      [`GET ${API.dataSettings}`]: () => json(keys),
      [`PUT ${API.dataSettings}`]: () => (refused ? json({ error: 'Alpaca refuses these keys.' }, 422) : json((keys = on))),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: 'paper' }),
      [`PUT ${API.prefs}/onboarding`]: noContent,
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.queryByRole('form', { name: 'Fundamentals (Eulerpool)' })).toBeNull();
    const goOn = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await settle();
    };
    type('Key ID', 'PKTESTKEY0001');
    await goOn();
    expect(screen.getByRole('heading', { name: 'Alpaca keys' })).toBeTruthy();
    expect(calls.some((call) => call.url === API.dataSettings && call.method === 'PUT')).toBe(false);
    type('Secret Key', 'secretsecret0001');
    await goOn();
    expect(screen.getByRole('alert').textContent).toBe('Alpaca refuses these keys.');
    expect(screen.getByRole('heading', { name: 'Alpaca keys' })).toBeTruthy();
    refused = false;
    await goOn();
    expect(calls.find((call) => call.url === API.dataSettings && call.method === 'PUT')?.body).toEqual({ alpaca: { key: 'PKTESTKEY0001', secret: 'secretsecret0001' } });
    expect(document.body.innerHTML).not.toContain('secretsecret0001');
    expect(screen.getByRole('heading', { name: 'Your broker' })).toBeTruthy();
    expect(simCard().disabled).toBe(false);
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
  it('walks a desk just set up through Alpaca’s keys then the broker; the next step waits for an account', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'alpaca' }));
    engine({
      [`GET ${API.dataSettings}`]: () => json({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } }),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: null }),
      [`PUT ${API.prefs}/onboarding`]: noContent,
    });
    render(<NoAccount failure="IB Gateway unreachable" />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Alpaca keys' })).toBeTruthy();
    // The step asks for the account itself: no account menu above it.
    expect(screen.queryByText('No account')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await settle();
    const broker = screen.getByRole('region', { name: 'Your broker' });
    expect(screen.queryByText('No account')).toBeNull();
    expect(broker.textContent).toContain('Open an account to go on.');
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Alpaca keys' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await settle();
    // A trader with a real account alone: on to the page whose menu opens it, the steps going on from there.
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'No account open' })).toBeTruthy();
    expect(screen.getByText('No account')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'limits' });
  });

  it('says why, and points to the keys right below rather than to the settings', async () => {
    engine({
      [`GET ${API.dataSettings}`]: () => json({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } }),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: null }),
    });
    render(<NoAccount failure={'Paper account: IB Gateway unreachable on 127.0.0.1:4002.\nSimulation: The Simulation needs free Alpaca keys.'} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'No account open' })).toBeTruthy();
    expect(document.body.textContent).toContain('IB Gateway unreachable on 127.0.0.1:4002.');
    expect((screen.getByRole('radio', { name: /^Simulation/ }) as HTMLButtonElement).textContent).toContain('below');
    expect(screen.getByRole('form', { name: 'Alpaca: US prices and news' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Settings › Data');
  });
});

describe('the desk run whole by Docker Compose', () => {
  const stack = (ibkr: object, hermes: object = {}) => ({ ibkr: { configured: false, login: null, state: 'ready', error: null, ...ibkr }, hermes: { configured: false, otherModel: null, state: 'ready', error: null, ...hermes } });
  const session = { authenticated: true, mode: 'sim' };

  it('opens the paper account once IBKR has taken its login, the password kept as typed and never shown again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    let asked = stack({});
    const calls = engine({
      [`GET ${API.session}`]: () => json(session),
      [`GET ${API.stackSettings}`]: () => json(asked),
      [`PUT ${API.stackIbkr}`]: () => json((asked = stack({ configured: true, login: 'ada42', state: 'applying' }))),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    const paper = screen.getByRole('radio', { name: /paper/i }) as HTMLButtonElement;
    expect(paper.disabled).toBe(true);
    expect(paper.textContent).toContain('Log in to it below first.');
    type('Username', 'ada42');
    type('Password', ' pass word ');
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await settle();
    expect(calls.find((call) => call.url === API.stackIbkr)?.body).toEqual({ login: 'ada42', password: ' pass word ' });
    // Followed until IBKR answers.
    expect(paper.disabled).toBe(true);
    expect(screen.getByRole('form', { name: 'IBKR paper account' }).textContent).toContain('Logging in, a minute or two…');
    asked = stack({ configured: true, login: 'ada42' });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(paper.disabled).toBe(false);
    expect(screen.getByRole('form', { name: 'IBKR paper account' }).textContent).toContain('Username: ada42');
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(document.body.innerHTML).not.toContain('pass word');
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
    fireEvent.click(screen.getByRole('radio', { name: /^Paper account/ }));
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(screen.getByText('Switching…')).toBeTruthy();
    session = { ...session, switching: null, failure: 'IB Gateway is not answering.' };
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole('alert').textContent).toBe('IB Gateway is not answering.');
    expect(screen.queryByText('Switching…')).toBeNull();
  });

  it('asks the login again when IBKR refuses it, and says why; Continue stays on one typed and not sent', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    const calls = engine({
      [`GET ${API.session}`]: () => json(session),
      [`GET ${API.stackSettings}`]: () => json(stack({ state: 'failed', error: 'IBKR refuses this login.' })),
      [`PUT ${API.stackIbkr}`]: () => json(stack({ configured: true, login: 'ada42', state: 'applying' })),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('IBKR refuses this login.');
    type('Username', 'ada42');
    type('Password', 'another');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await settle();
    expect(calls.some((call) => call.url === API.stackIbkr)).toBe(true);
    expect(screen.getByRole('heading', { name: 'Your broker' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['no key given', {}, null, 'No key'],
    ['a key given a moment ago', { configured: true, state: 'applying' }, 1, 'Starting, a few minutes…'],
    ['a key given, Hermes not heard yet', { configured: true }, null, 'Starting, a few minutes…'],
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
    const model = screen.getByRole('form', { name: 'Claude API key' });
    expect([...model.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['Get a key', 'Claim your monthly API credits']);
    fireEvent.change(model.querySelector('input')!, { target: { value: ' sk-ant-api03-abcdefghij ' } });
    fireEvent.submit(model);
    await settle();
    expect(calls.find((call) => call.url === API.stackHermes)?.body).toEqual({ anthropicKey: 'sk-ant-api03-abcdefghij' });
    expect(model.textContent).toContain('Hermes is restarting, a few minutes…');
  });
});
