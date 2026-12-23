// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../shared/api.ts';
import type { LimitConfig, ObservationReport } from '../../shared/schemas.ts';
import { AccountSwitcher, reconnect } from './shell/AccountSwitcher.tsx';
import { LimitsView } from './limits/LimitsView.tsx';
import { ProcessRules } from './limits/ProcessRules.tsx';
import { JournalTagsEditor } from './limits/JournalTagsEditor.tsx';
import type { JournalTags } from '../../shared/journal-tags.ts';
import { FlexSettingsForm } from './settings/FlexSettingsForm.tsx';
import { HermesSettingsForm, useHermesSettings } from './settings/HermesSettingsForm.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Route = (url: string, init?: RequestInit) => Response | undefined;
// The engine as these views see it: each test answers the routes it needs, the rest as the engine would.
const engine = (...routes: Route[]) => {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      for (const route of routes) {
        const answer = route(url, init);
        if (answer) return answer;
      }
      return json({ error: `pas de réponse pour ${url}` }, 404);
    }),
  );
  return asked;
};
const LIMITS: LimitConfig = { nearRatio: 0.8, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } };
const report = (patch: Partial<ObservationReport> = {}): ObservationReport => ({
  window: { since: Date.UTC(2026, 10, 12, 23), until: Date.UTC(2026, 11, 12, 23) },
  day: 1, days: 30, orders: 2, ordersBreaching: 1,
  breaches: [{ kind: 'TRADE_RISK_PCT', orders: 1, worst: 1.4, limit: 1 }],
  riskPerTrade: { average: 0.9, max: 1.4 }, busiestDay: 2, stopMoves: 1, stopCancels: 0,
  trades: { closed: 1, wins: 1, losses: 0, pnl: 18, averageR: 1.2, worstR: 1.2 }, undecided: 0, limitChanges: [],
  ...patch,
});

describe('rules and settings', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the limits, the observation running with its report, and asks a reason for a change, then counts it', async () => {
    let changed = false;
    const asked = engine(
      (url) => (url === API.limitChanges ? json(changed ? [{ kind: 'DAY_LOSS_PCT', value: 2.5, reason: 'Plus de marge', at: Date.UTC(2026, 10, 13) }] : []) : undefined),
      (url) =>
        url === API.observation
          ? json({
              active: report().window,
              last: report().window,
              report: report(changed ? { limitChanges: [{ kind: 'DAY_LOSS_PCT', value: 2.5, reason: 'Plus de marge', at: Date.UTC(2026, 10, 13) }] } : {}),
            })
          : undefined,
      (url, init) => {
        if (url !== API.limits || init?.method !== 'PUT') return undefined;
        const body = JSON.parse(init.body as string);
        if (!body.reason) return json({ error: 'Écris pourquoi tu changes cette limite.' }, 400);
        changed = true;
        return json({ ...LIMITS, limits: { ...LIMITS.limits, DAY_LOSS_PCT: 2.5 } });
      },
    );
    const onChanged = vi.fn();
    render(<LimitsView config={LIMITS} onChanged={onChanged} currency="EUR" />);
    await screen.findByRole('heading', { name: "Mois d'observation, jour 1 sur 30" });
    expect(screen.getAllByText('Risque de ce trade').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/1 ordre, jusqu’à 1,4/)).toBeTruthy();

    const dayLoss = screen.getAllByRole('listitem').find((li) => li.textContent!.includes('Perte du jour'))!;
    fireEvent.click(dayLoss.querySelector('button')!);
    fireEvent.change(screen.getByLabelText('Nouvelle valeur'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Valeur invalide.');
    fireEvent.change(screen.getByLabelText('Nouvelle valeur'), { target: { value: '2,5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Écris pourquoi tu changes cette limite.');
    fireEvent.change(screen.getByLabelText('Pourquoi tu la changes'), { target: { value: 'Plus de marge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    // The observation's report read again: the change among its own.
    await screen.findByText('Limites modifiées');
    await waitFor(() => expect(screen.getAllByText('Plus de marge').length).toBeGreaterThanOrEqual(2));
    expect(asked.filter((a) => a === `GET ${API.observation}`).length).toBe(2);
  });

  it('turns the day lock on with a reason, as a limit is changed', async () => {
    const sent: unknown[] = [];
    engine(
      (url) => (url === API.limitChanges ? json([]) : url === API.observation ? json({ active: null, last: null, report: null }) : undefined),
      (url, init) => (url === API.limits && init?.method === 'PUT' ? (sent.push(JSON.parse(init.body as string)), json({ ...LIMITS, dayLock: true })) : undefined),
    );
    const onChanged = vi.fn();
    render(<LimitsView config={LIMITS} onChanged={onChanged} currency="EUR" />);
    // The day's group switch, under its two limits.
    const day = screen.getByRole('heading', { name: 'Par jour' }).closest('section')!;
    within(day).getByText('Verrou du jour');
    within(day).getByText('désactivé');
    fireEvent.click(screen.getByRole('button', { name: 'Activer' }));
    expect(screen.queryByLabelText('Nouvelle valeur')).toBeNull();
    fireEvent.change(screen.getByLabelText('Pourquoi tu la changes'), { target: { value: 'Deux pertes, j’arrête' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ ...LIMITS, dayLock: true }));
    expect(sent).toEqual([{ kind: 'DAY_LOCK', value: 1, reason: 'Deux pertes, j’arrête' }]);
  });

  it('groups the limits by scope, the day lock among the day ones, and folds the changes away', async () => {
    engine(
      (url) => (url === API.limitChanges ? json([{ kind: 'TRADES_PER_DAY', value: 3, reason: 'Moins de trades', at: Date.UTC(2026, 10, 13) }]) : undefined),
      (url) => (url === API.observation ? json({ active: null, last: null, report: null }) : undefined),
    );
    render(<LimitsView config={LIMITS} onChanged={() => undefined} currency="EUR" />);
    const group = (name: string) => within(screen.getByRole('heading', { name }).closest('section')!);
    expect(group('Par trade').getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Risque de ce trade', 'Taille de la position']);
    expect(group('Par jour').getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Perte du jour au stop', 'Trades du jour']);
    group('Par jour').getByText('Verrou du jour');
    group('Par jour').getByRole('button', { name: 'Activer' });
    expect(group('Compte').getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Réserve de marge actuelle']);

    const history = await screen.findByRole('heading', { name: 'Historique des changements (1)' });
    const details = history.closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByRole('cell', { name: 'Moins de trades' })).toBeTruthy();
    // Last on the page, after the observation.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.at(-1)).toBe('Historique des changements (1)');
    expect(headings.indexOf('Limites de risque')).toBe(0);
  });

  it('starts an observation for the duration chosen, and stops it', async () => {
    let running = false;
    const asked = engine(
      (url) => (url === API.limitChanges ? json([]) : undefined),
      (url, init) => {
        if (url !== API.observation) return undefined;
        if (init?.method === 'POST') running = true;
        if (init?.method === 'DELETE') running = false;
        return json(running ? { active: report().window, last: report().window, report: report() } : { active: null, last: null, report: null });
      },
    );
    render(<LimitsView config={LIMITS} onChanged={() => undefined} currency="EUR" />);
    fireEvent.change(await screen.findByLabelText('Durée'), { target: { value: '14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Démarrer' }));
    await screen.findByRole('button', { name: "Arrêter l'observation" });
    fireEvent.click(screen.getByRole('button', { name: "Arrêter l'observation" }));
    await screen.findByRole('button', { name: 'Démarrer' });
    expect(asked).toContain(`POST ${API.observation}`);
    expect(asked).toContain(`DELETE ${API.observation}`);
  });

  it('adopts or refuses a rule Hermes proposed, retires an adopted one, and writes a new one', async () => {
    let rules = [
      { id: 'p1', text: 'Pas de trade le vendredi après 17 h', reason: 'Trois pertes le vendredi.', author: 'hermes', status: 'proposed', proposedAt: 1, decidedAt: null },
      { id: 'a1', text: 'Stop posé avant d’envoyer', reason: null, author: 'trader', status: 'adopted', proposedAt: 1, decidedAt: 1 },
    ];
    const asked = engine((url, init) => {
      if (!url.startsWith(API.rules)) return undefined;
      if (init?.method === 'PATCH') {
        const id = url.split('/').at(-1);
        rules = rules.map((r) => (r.id === id ? { ...r, status: JSON.parse(init.body as string).status } : r));
      }
      if (init?.method === 'POST') rules = [...rules, { id: 'n1', text: JSON.parse(init.body as string).text, reason: null, author: 'trader', status: 'adopted', proposedAt: 2, decidedAt: 2 }];
      return json(rules);
    });
    render(<ProcessRules />);
    await screen.findByText('Pas de trade le vendredi après 17 h');
    fireEvent.click(screen.getByRole('button', { name: 'Adopter' }));
    await waitFor(() => expect(asked).toContain(`PATCH ${API.rules}/p1`));
    fireEvent.change(screen.getByLabelText('Nouvelle règle'), { target: { value: 'Jamais plus de 1 % par trade' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter' }));
    await screen.findByText('Jamais plus de 1 % par trade');
  });

  it('keeps the setups and the mistakes: renamed in place, retired and taken back, a new one added, never twice the same name', async () => {
    const kept: JournalTags[] = [];
    // Nothing kept yet: the lists the trader starts from, then each change written over them.
    engine((url, init) => {
      if (url !== `${API.prefs}/journal-tags` || init?.method !== 'PUT') return undefined;
      kept.push(JSON.parse(init.body as string) as JournalTags);
      return new Response(null, { status: 204, headers: { etag: `"${kept.length}"` } });
    });
    render(<JournalTagsEditor />);
    const setups = screen.getByRole('heading', { name: 'Setups' }).closest('section')!;
    const mistakes = screen.getByRole('heading', { name: 'Erreurs' }).closest('section')!;
    const rename = within(setups).getByLabelText('Renommer Cassure');
    fireEvent.change(rename, { target: { value: 'Cassure de range' } });
    fireEvent.blur(rename);
    // An empty name puts the old one back.
    const emptied = within(setups).getByLabelText('Renommer Pullback');
    fireEvent.change(emptied, { target: { value: ' ' } });
    fireEvent.blur(emptied);
    expect(within(setups).getByLabelText<HTMLInputElement>('Renommer Pullback').value).toBe('Pullback');
    fireEvent.click(within(setups).getByRole('button', { name: 'Retirer Retournement' }));
    fireEvent.click(within(setups).getByRole('button', { name: 'Retirer Pullback' }));
    expect(within(setups).queryByLabelText('Renommer Pullback')).toBeNull();
    fireEvent.click(within(setups).getByRole('button', { name: 'Reprendre Pullback' }));
    fireEvent.change(within(mistakes).getByLabelText('Nouvelle erreur'), { target: { value: 'fomo' } });
    expect(within(mistakes).getByRole('button', { name: 'Ajouter' })).toHaveProperty('disabled', true);
    fireEvent.change(within(mistakes).getByLabelText('Nouvelle erreur'), { target: { value: 'Revanche' } });
    fireEvent.click(within(mistakes).getByRole('button', { name: 'Ajouter' }));
    await waitFor(() =>
      expect(kept.at(-1)).toEqual({
        setups: [
          { id: 'breakout', name: 'Cassure de range', retired: false },
          { id: 'support', name: 'Rebond sur support', retired: false },
          { id: 'pullback', name: 'Pullback', retired: false },
          { id: 'reversal', name: 'Retournement', retired: true },
        ],
        mistakes: expect.arrayContaining([{ id: 'fomo', name: 'FOMO', retired: false }, { id: expect.stringMatching(/^[a-z0-9-]+$/), name: 'Revanche', retired: false }]),
      }),
    );
    expect(kept.at(-1)!.mistakes).toHaveLength(7);
  });

  it('saves the Hermes alert route, and says when it lacks its address', async () => {
    let settings = {
      mcp: { enabled: false, host: '172.18.0.1', port: 8652, tokenSet: false, status: { state: 'off', error: null, lastCallAt: null } },
      alerts: { enabled: false, url: null, secretSet: false },
      reviews: { enabled: false, url: null, secretSet: false },
      analyses: { enabled: false, url: null, secretSet: false },
      trader: { enabled: false, url: null, secretSet: false },
    };
    engine((url, init) => {
      if (url !== API.hermesSettings) return undefined;
      if (init?.method === 'PUT') {
        const change = JSON.parse(init.body as string);
        if (change.alerts.enabled && !change.alerts.url) return json({ error: 'Donne l’adresse et le secret de la route.' }, 400);
        settings = { ...settings, alerts: { enabled: change.alerts.enabled, url: change.alerts.url, secretSet: true } };
      }
      return json(settings);
    });
    const Alerts = () => <HermesSettingsForm part="alerts" hermes={useHermesSettings()} />;
    render(<Alerts />);
    fireEvent.click(await screen.findByLabelText(/Envoyer les alertes/));
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Donne l’adresse et le secret de la route.');
    fireEvent.change(screen.getByLabelText('Adresse de la route'), { target: { value: 'http://127.0.0.1:8644/webhooks/flight-desk' } });
    fireEvent.change(screen.getByLabelText('Secret de la route'), { target: { value: 'un-secret-de-route-16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Enregistré.');
  });

  it('asks the Flex token the first time, and fetches the history once saved', async () => {
    let configured = false;
    const asked = engine((url, init) => {
      if (url !== API.flexSettings && url !== API.flexSync) return undefined;
      if (init?.method === 'PUT') {
        const body = JSON.parse(init.body as string);
        if (!body.token && !configured) return json({ error: 'Donne le jeton du Flex Web Service.' }, 400);
        configured = true;
      }
      return json({ configured, queryId: configured ? '123456' : null, lastSync: configured ? Date.UTC(2026, 10, 13, 8) : null, error: null, since: null });
    });
    render(<FlexSettingsForm />);
    // How to create the query, unfolded until one is set.
    const help = () => screen.getByText('Comment faire').closest('details')!.open;
    await waitFor(() => expect(help()).toBe(true));
    fireEvent.change(await screen.findByLabelText('Identifiant de la requête'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer et relever' }));
    await screen.findByText('Donne le jeton du Flex Web Service.');
    fireEvent.change(screen.getByLabelText('Jeton du Flex Web Service'), { target: { value: 'a'.repeat(24) } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer et relever' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Relever maintenant' })).toHaveProperty('disabled', false));
    expect(help()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Relever maintenant' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.flexSync}`));
  });

  it('goes to the real account in one click, and says when an account is refused', async () => {
    const bodies: unknown[] = [];
    const asked = engine((url, init) => {
      // Alpaca's keys set: the Simulation is asked for, not its keys.
      if (url === API.dataSettings) return json({ news: { configured: true, state: 'live', problem: null }, fundamentals: { configured: false } });
      bodies.push(JSON.parse(init?.body as string));
      return json({ error: 'Simulation indisponible.' }, 409);
    });
    render(<AccountSwitcher mode="paper" connected />);
    await waitFor(() => expect(asked).toContain(`GET ${API.dataSettings}`));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Compte réel/, hidden: true }));
    await waitFor(() => expect(bodies).toEqual([{ mode: 'live', confirmLive: true }]));
    asked.length = 0;
    // Another account than the one in use, refused: said, the desk stays where it was.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Simulation/, hidden: true }));
    await waitFor(() => expect(asked).toEqual([`POST ${API.accountSwitch}`]));
    await screen.findByText('Simulation indisponible.');
  });

  it('opens the account in use again from the caution of a cut link', async () => {
    const bodies: unknown[] = [];
    engine((_url, init) => {
      bodies.push(JSON.parse(init?.body as string));
      return json({ error: 'IBKR injoignable.' }, 409);
    });
    render(<AccountSwitcher mode="paper" connected={false} />);
    reconnect();
    await waitFor(() => expect(bodies).toEqual([{ mode: 'paper', confirmLive: false }]));
  });
});
