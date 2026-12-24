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
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the desk’s first opening', () => {
  it('welcomes, then creates the one account, its two passwords matching, and opens the steps after it', async () => {
    const calls = engine({ [`POST ${API.setup}`]: noContent, [`PUT ${API.prefs}/onboarding`]: noContent });
    const created = vi.fn();
    render(<SetupScreen onCreated={created} />);
    expect(screen.getByRole('heading', { name: 'Bienvenue' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Commencer' }));

    type('Prénom', 'Ada');
    type(/^Mot de passe/, 'un mot de passe');
    type('Confirme le mot de passe', 'un autre');
    fireEvent.submit(screen.getByRole('button', { name: 'Créer mon compte' }).closest('form')!);
    expect(screen.getByRole('alert').textContent).toBe('Les deux mots de passe diffèrent.');
    expect(calls).toEqual([]);

    type('Confirme le mot de passe', 'un mot de passe');
    fireEvent.submit(screen.getByRole('button', { name: 'Créer mon compte' }).closest('form')!);
    await settle();
    expect(calls.find((call) => call.url === API.setup)?.body).toEqual({ name: 'Ada', password: 'un mot de passe' });
    // The next steps waiting, for this browser and the engine.
    expect(calls.find((call) => call.url === `${API.prefs}/onboarding`)?.body).toEqual({ step: 'alpaca' });
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'alpaca' });
    expect(created).toHaveBeenCalledOnce();
  });

  it('says the engine’s refusal', async () => {
    engine({ [`POST ${API.setup}`]: () => json({ error: 'Le compte du poste existe déjà : connecte-toi.' }, 409) });
    render(<SetupScreen onCreated={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Commencer' }));
    type('Prénom', 'Eve');
    type(/^Mot de passe/, 'un mot de passe');
    type('Confirme le mot de passe', 'un mot de passe');
    fireEvent.submit(screen.getByRole('button', { name: 'Créer mon compte' }).closest('form')!);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('existe déjà');
  });

  it('sets the limits changed, with their reason, then moves on; a desk set up before shows no step', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'limits' }));
    const changed = { ...DEFAULT_LIMIT_CONFIG, limits: { ...DEFAULT_LIMIT_CONFIG.limits, TRADE_RISK_PCT: 0.5 } };
    const calls = engine({ [`PUT ${API.limits}`]: () => json(changed), [`PUT ${API.prefs}/onboarding`]: noContent });
    const onChanged = vi.fn();
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={onChanged} />);
    expect(screen.getByRole('heading', { name: 'Tes limites de risque' })).toBeTruthy();
    // Shown as the desk writes numbers; a value that is none stops at once, nothing sent.
    expect((screen.getByLabelText('Perte du jour au stop') as HTMLInputElement).value).toBe('1,5');
    type('Risque de ce trade', 'un');
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(screen.getByRole('alert').textContent).toBe('Risque de ce trade : valeur invalide.');
    type('Risque de ce trade', '0,5');
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    await settle();
    // The one limit changed, and none of the others.
    expect(calls.filter((call) => call.url === API.limits).map((call) => call.body)).toEqual([{ kind: 'TRADE_RISK_PCT', value: 0.5, reason: 'Réglée à la mise en route du poste.' }]);
    expect(onChanged).toHaveBeenCalledWith(changed);
    expect(screen.getByRole('heading', { name: 'Données et Hermes' })).toBeTruthy();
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

  it('lets Alpaca\'s keys wait, saying where they go later; the Simulation then waits for them', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'alpaca' }));
    engine({ [`GET ${API.dataSettings}`]: () => json(off), [`GET ${API.session}`]: () => json({ authenticated: true, mode: 'paper' }), [`PUT ${API.prefs}/onboarding`]: noContent });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Clés Alpaca' })).toBeTruthy();
    const step = screen.getByRole('region', { name: 'Clés Alpaca' });
    expect(step.textContent).toContain('Facultatif');
    expect(step.textContent).toContain('Réglages › Données');
    expect(step.textContent).toContain('vrais cours des actions US (différés de 15 min)');
    expect(step.textContent).toContain('jamais dans le navigateur');
    fireEvent.click(screen.getByRole('button', { name: 'Plus tard' }));
    await settle();
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'broker' });
    expect(screen.getByRole('heading', { name: 'Ton courtier' })).toBeTruthy();
    expect(simCard().disabled).toBe(true);
    expect(simCard().textContent).toContain('Demande les clés gratuites d’Alpaca, à l’étape d’avant.');
  });

  it('takes Alpaca\'s keys at their step, then opens the Simulation to a pick', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'alpaca' }));
    let keys = off;
    const calls = engine({
      [`GET ${API.dataSettings}`]: () => json(keys),
      [`PUT ${API.dataSettings}`]: () => json((keys = on)),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: 'paper' }),
      [`PUT ${API.prefs}/onboarding`]: noContent,
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.queryByRole('form', { name: 'Fondamentaux (Eulerpool)' })).toBeNull();
    type('Identifiant de clé (Key ID)', 'PKTESTKEY0001');
    type('Clé secrète (Secret Key)', 'secretsecret0001');
    fireEvent.submit(screen.getByRole('form', { name: 'Alpaca : cours US et news' }));
    await settle();
    expect(calls.find((call) => call.url === API.dataSettings && call.method === 'PUT')?.body).toEqual({ alpaca: { key: 'PKTESTKEY0001', secret: 'secretsecret0001' } });
    expect(document.body.innerHTML).not.toContain('secretsecret0001');
    // Given: nothing left to skip.
    expect(screen.queryByRole('button', { name: 'Plus tard' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'Ton courtier' })).toBeTruthy();
    expect(simCard().disabled).toBe(false);
  });

  it('asks each key, says what it adds, sends it once and never shows it again; the rest of the page learns it', async () => {
    const on = { ...off, fundamentals: { configured: true } };
    const calls = engine({ [`GET ${API.dataSettings}`]: () => json(off), [`PUT ${API.dataSettings}`]: () => json(on) });
    const told = vi.fn();
    window.addEventListener('desk:data-sources', told);
    render(<DataSourcesForm />);
    await settle();
    const eulerpool = screen.getByRole('form', { name: 'Fondamentaux (Eulerpool)' });
    expect(eulerpool.textContent).toContain('L’analyse fondamentale de Hermes');
    expect(eulerpool.textContent).toContain('Désactivée');
    type('Clé d’API', 'eulerpool-key-0001');
    fireEvent.submit(eulerpool);
    await settle();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ eulerpool: 'eulerpool-key-0001' });
    expect(eulerpool.textContent).toContain('Active');
    expect(screen.queryByLabelText('Clé d’API')).toBeNull();
    expect(document.body.innerHTML).not.toContain('eulerpool-key-0001');
    expect(told).toHaveBeenCalledOnce();
    window.removeEventListener('desk:data-sources', told);
  });

});

describe('the desk with no account open', () => {
  it('walks a desk just set up through Alpaca’s keys then the broker, its language told to the engine; the next step waits for an account', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'alpaca' }));
    const calls = engine({
      [`GET ${API.dataSettings}`]: () => json({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } }),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: null }),
      [`PUT ${API.prefs}/onboarding`]: noContent,
      [`PUT ${API.prefs}/language`]: noContent,
    });
    render(<NoAccount failure="IB Gateway injoignable" />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Clés Alpaca' })).toBeTruthy();
    expect(calls.filter((call) => call.url === `${API.prefs}/language`).map((call) => call.method)).toEqual(['GET', 'PUT']);
    fireEvent.click(screen.getByRole('button', { name: 'Plus tard' }));
    await settle();
    const broker = screen.getByRole('region', { name: 'Ton courtier' });
    expect(broker.textContent).toContain('Ouvre un compte pour continuer.');
    expect((screen.getByRole('button', { name: 'Continuer' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retour' }));
    expect(screen.getByRole('heading', { name: 'Clés Alpaca' })).toBeTruthy();
  });

  it('says why, and points to the keys right below rather than to the settings', async () => {
    engine({
      [`GET ${API.dataSettings}`]: () => json({ news: { configured: false, state: 'off', problem: null }, fundamentals: { configured: false } }),
      [`GET ${API.session}`]: () => json({ authenticated: true, mode: null }),
    });
    render(<NoAccount failure={'Compte démo : IB Gateway injoignable sur 127.0.0.1:4002.\nSimulation : La Simulation demande les clés gratuites d’Alpaca.'} />);
    await settle();
    expect(screen.getByRole('heading', { name: 'Aucun compte ouvert' })).toBeTruthy();
    expect(document.body.textContent).toContain('IB Gateway injoignable sur 127.0.0.1:4002.');
    expect((screen.getByRole('radio', { name: /^Simulation/ }) as HTMLButtonElement).textContent).toContain('ci-dessous');
    expect(screen.getByRole('form', { name: 'Alpaca : cours US et news' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Réglages › Données');
  });
});

describe('the desk run whole by Docker Compose', () => {
  const stack = (ibkr: object, hermes: object = {}) => ({ ibkr: { configured: false, login: null, ...ibkr }, hermes: { configured: false, provider: null, model: null, discord: false, state: 'ready', error: null, ...hermes } });
  const session = { authenticated: true, mode: 'sim' };

  it('opens the paper account once its IBKR login is given, the password kept as typed and never shown again', async () => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'broker' }));
    const calls = engine({
      [`GET ${API.session}`]: () => json(session),
      [`GET ${API.stackSettings}`]: () => json(stack({})),
      [`PUT ${API.stackIbkr}`]: () => json(stack({ configured: true, login: 'ada42' })),
    });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    const paper = screen.getByRole('radio', { name: /démo/i }) as HTMLButtonElement;
    expect(paper.disabled).toBe(true);
    expect(paper.textContent).toContain('Donne d’abord ses identifiants, ci-dessous.');
    type('Identifiant', 'ada42');
    type('Mot de passe', ' pass word ');
    fireEvent.submit(screen.getByRole('form', { name: 'Compte démo IBKR (paper trading)' }));
    await settle();
    expect(calls.find((call) => call.url === API.stackIbkr)?.body).toEqual({ login: 'ada42', password: ' pass word ' });
    expect(paper.disabled).toBe(false);
    expect(screen.getByRole('form', { name: 'Compte démo IBKR (paper trading)' }).textContent).toContain('Identifiant : ada42');
    expect(screen.queryByLabelText('Mot de passe')).toBeNull();
    expect(document.body.innerHTML).not.toContain('pass word');
  });

  it.each([
    ['no key given', {}, null, 'Sans clé'],
    ['a key given a moment ago', { configured: true, state: 'applying' }, 1, 'Il démarre, quelques minutes…'],
    ['a key given, Hermes not heard yet', { configured: true }, null, 'Il démarre, quelques minutes…'],
    ['Hermes there', { configured: true }, 1, 'Relié'],
    ['his setup failed', { configured: true, state: 'failed', error: 'no' }, 1, 'En échec : Réglages › Hermes'],
  ])('says where Hermes stands on the summary: %s', async (_, hermes, lastCallAt, said) => {
    localStorage.setItem('flight-desk:onboarding', JSON.stringify({ step: 'ready' }));
    engine({ [`GET ${API.session}`]: () => json({ ...session, name: 'Ada' }), [`GET ${API.stackSettings}`]: () => json(stack({}, hermes)), [`GET ${API.hermesSettings}`]: () => json({ mcp: { status: { lastCallAt } } }) });
    render(<OnboardingSteps limitConfig={DEFAULT_LIMIT_CONFIG} onLimitsChanged={vi.fn()} />);
    await settle();
    expect(screen.getByText('Hermes', { selector: 'dt' }).nextSibling!.textContent).toBe(said);
  });

  it('gives Hermes his model and, if wanted, Discord, and says while he takes them', async () => {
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
    // Claude by default, a key alone; another provider asks for its model, a server of yours for its address.
    const model = screen.getByRole('form', { name: 'Modèle de Hermes' });
    const asked = () => [...model.querySelectorAll('input')].map((input) => input.labels![0]!.textContent);
    const choose = (provider: string) => fireEvent.change(model.querySelector('select')!, { target: { value: provider } });
    expect(asked()).toEqual(['Clé d’API']);
    choose('openai-codex');
    expect(asked()).toEqual(['Modèle, tel que le fournisseur l’écrit']);
    choose('custom');
    expect(asked()).toHaveLength(3);
    choose('openai-api');
    expect(asked()).toEqual(['Modèle, tel que le fournisseur l’écrit', 'Clé d’API']);
    const [name, key] = model.querySelectorAll('input');
    fireEvent.change(name!, { target: { value: 'some-model' } });
    fireEvent.change(key!, { target: { value: 'sk-proj-abcdefghij' } });
    fireEvent.submit(model);
    await settle();
    expect(calls.find((call) => call.url === API.stackHermes)?.body).toEqual({ model: { provider: 'openai-api', model: 'some-model', key: 'sk-proj-abcdefghij' } });
    expect(model.textContent).toContain('Hermes redémarre, quelques minutes…');
    // Discord stays optional: its card asks nothing until filled in, and offers nothing to take off.
    expect(screen.getByRole('form', { name: 'Discord (facultatif)' }).textContent).not.toContain('Retirer');
  });
});
