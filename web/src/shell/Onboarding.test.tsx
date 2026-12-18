// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import { DEFAULT_LIMIT_CONFIG } from '../../../shared/risk.ts';
import { DataSourcesForm } from '../settings/DataSourcesForm.tsx';
import { OnboardingSteps, SetupScreen } from './Onboarding.tsx';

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
    render(<SetupScreen setup={{ open: true, closesAt: Date.now() + 600_000 }} onCreated={created} />);
    expect(screen.getByRole('heading', { name: 'Bienvenue' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Commencer' }));

    expect(screen.getByText(/le premier à ouvrir le poste crée son compte/)).toBeTruthy();
    type('Prénom', 'Ada');
    type(/^Mot de passe/, 'un mot de passe');
    type('Encore une fois', 'un autre');
    fireEvent.submit(screen.getByRole('button', { name: 'Créer mon compte' }).closest('form')!);
    expect(screen.getByRole('alert').textContent).toBe('Les deux mots de passe diffèrent.');
    expect(calls).toEqual([]);

    type('Encore une fois', 'un mot de passe');
    fireEvent.submit(screen.getByRole('button', { name: 'Créer mon compte' }).closest('form')!);
    await settle();
    expect(calls.find((call) => call.url === API.setup)?.body).toEqual({ name: 'Ada', password: 'un mot de passe' });
    // The next steps waiting, for this browser and the engine.
    expect(calls.find((call) => call.url === `${API.prefs}/onboarding`)?.body).toEqual({ step: 'broker' });
    expect(JSON.parse(localStorage.getItem('flight-desk:onboarding')!)).toEqual({ step: 'broker' });
    expect(created).toHaveBeenCalledOnce();
  });

  it('says the engine’s refusal, and past the window how to open it again', async () => {
    engine({ [`POST ${API.setup}`]: () => json({ error: 'Le compte du poste existe déjà : connecte-toi.' }, 409) });
    const { unmount } = render(<SetupScreen setup={{ open: true, closesAt: null }} onCreated={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Commencer' }));
    type('Prénom', 'Eve');
    type(/^Mot de passe/, 'un mot de passe');
    type('Encore une fois', 'un mot de passe');
    fireEvent.submit(screen.getByRole('button', { name: 'Créer mon compte' }).closest('form')!);
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('existe déjà');
    unmount();

    render(<SetupScreen setup={{ open: false, closesAt: 0 }} onCreated={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Création du compte fermée' })).toBeTruthy();
    expect(screen.getByText(/systemctl --user restart flight-desk/)).toBeTruthy();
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
  const off = { news: { configured: false, fromEnv: false, state: 'off', problem: null }, fundamentals: { configured: false, fromEnv: false } };

  it('asks each key, says what it adds, sends it once and never shows it again; the rest of the page learns it', async () => {
    const on = { ...off, fundamentals: { configured: true, fromEnv: false } };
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

  it('leaves a key of .env to .env', async () => {
    engine({ [`GET ${API.dataSettings}`]: () => json({ ...off, news: { configured: true, fromEnv: true, state: 'live', problem: null } }) });
    render(<DataSourcesForm />);
    await settle();
    const news = screen.getByRole('form', { name: 'News (Alpaca)' });
    expect(news.textContent).toContain('Réglée dans .env');
    expect(news.querySelector('input')).toBeNull();
    expect(news.querySelector('button')).toBeNull();
  });
});
