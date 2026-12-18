// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { HarvestStatus, LabRun, LabState } from '../../../shared/lab.ts';
import { LabView } from './LabView.tsx';

// The chart needs a canvas jsdom has not: the lab chart is left out of these tests.
vi.mock('./LabChart.tsx', () => ({ LabChart: () => <div data-testid="lab-chart" /> }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Route = (url: string, init?: RequestInit) => Response | undefined;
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

const HARVEST: HarvestStatus = { running: false, done: 2, total: 40, current: null, failed: [{ symbol: 'MC', error: 'introuvable' }] };
const RUN: LabRun = {
  id: 'run-1',
  name: 'Essai',
  createdAt: 1,
  capital: 10_000,
  baseCurrency: 'EUR',
  fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 },
  startTime: Date.UTC(2020, 0, 2),
  endTime: null,
  clock: Date.UTC(2020, 0, 10),
  status: 'paused',
  turns: 3,
  maxTurns: 300,
  limits: { nearRatio: 0.9, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } },
  strategyVersion: 1,
  cash: 8000,
  nav: 10_250,
  turnOpenedAt: null,
  notice: null,
  blind: false,
  source: null,
  holdout: false,
  benchmark: 'SPY',
  benchmarkNav: 10_100,
};
const STATE: LabState = { run: RUN, positions: [{ symbol: 'AIR', currency: 'EUR', qty: 20, avgCost: 100, marketPrice: 112.5 }], orders: [], events: [{ at: RUN.clock, kind: 'fill', symbol: 'AIR', text: 'Entrée AIR exécutée : BUY 20 à 100.' }], strategy: null, turn: null, reviewDue: false };

describe('the lab view', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the harvest, starts it, and creates a run with its limits', async () => {
    let runs: LabRun[] = [];
    const asked = engine(
      (url) => (url === `${API.lab}/harvest` ? json(HARVEST) : undefined),
      (url, init) => {
        if (url !== `${API.lab}/runs`) return undefined;
        if (init?.method === 'POST') {
          runs = [RUN];
          return json(RUN, 201);
        }
        return json(runs);
      },
      (url) => (url === `${API.lab}/runs/run-1` ? json(STATE) : undefined),
      (url) => (url.startsWith(`${API.lab}/runs/run-1/`) ? json([]) : undefined),
      (url) => (url === `${API.lab}/symbols` ? json([]) : undefined),
      (url) => (url.startsWith(`${API.lab}/proposals`) ? json([]) : undefined),
      (url) => (url.endsWith('/api/prefs/lab-turn-cost') ? json(0.6) : undefined),
    );
    render(<LabView onProposal={vi.fn()} />);
    expect(await screen.findByText(/2 valeurs sur 40 récoltées/)).toBeTruthy();
    expect(screen.getByText(/Refusées : MC/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Récolter l’historique' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/harvest`));

    fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'Essai' } });
    fireEvent.change(screen.getByLabelText(/Risque de ce trade/), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer le run' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/runs`));
    const sent = JSON.parse((vi.mocked(fetch).mock.calls.find(([url, init]) => url === `${API.lab}/runs` && init?.method === 'POST')![1] as RequestInit).body as string) as { name: string; capital: number; limits: { TRADE_RISK_PCT: number } };
    expect(sent).toMatchObject({ name: 'Essai', capital: 10_000, baseCurrency: 'USD', maxTurns: 300, startDay: '2020-01-02', limits: { TRADE_RISK_PCT: 0.5, POSITION_PCT: 20 } });

    // The run opens: its status, its clock, its figures, Hermes' events, and its controls.
    expect(await screen.findByRole('radio', { name: /Essai · En pause/ })).toBeTruthy();
    expect(await screen.findByText(/Horloge au 10 janv. 2020, tour 3 sur 300/)).toBeTruthy();
    expect(screen.getByText(/Entrée AIR exécutée : BUY 20 à 100\./)).toBeTruthy();
    expect(screen.getByText(/Position AIR : 20 à 100,00, dernier 112,50/)).toBeTruthy();
    expect(screen.getByTestId('lab-chart')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Un tour' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.lab}/runs/run-1/step`));
  });
});
