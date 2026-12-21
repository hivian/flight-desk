// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LabRun, LabTrade, LabTradePlan } from '../../../shared/lab.ts';
import { TradesBlock } from './LabTrades.tsx';

// The chart needs a canvas jsdom has not: it says which trade it was given.
vi.mock('./LabChart.tsx', () => ({ LabChart: ({ focus }: { focus?: LabTrade }) => <div data-testid="lab-chart">{focus?.id}</div> }));

const day = (d: number) => Date.UTC(2024, 2, d);
const RUN = {
  id: 'run-1', name: 'Rejeu', createdAt: 1, capital: 10_000, baseCurrency: 'EUR', fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 }, startTime: day(1), endTime: null, clock: day(28), status: 'paused', turns: 9, maxTurns: 300,
  limits: { nearRatio: 0.9, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } },
  strategyVersion: 2, cash: 8000, nav: 10_250, turnOpenedAt: null, notice: null, blind: false, source: null, holdout: false, benchmark: 'SPY', benchmarkNav: 10_100, barSource: 'ibkr', companyEvents: true,
} satisfies LabRun;
const sessions = (from: number, to: number) => Math.round((to - from) / 86_400_000);

const PLAN: LabTradePlan = {
  placedAt: day(4), orderType: 'LMT', entry: 100, reference: 100, qty: 20, stop: 95, stopSource: 'risk', target: 115, targetSource: 'order', riskAsked: 1, riskPct: 1, riskLimit: 1, nav: 10_000,
  thesis: 'Retour sur la moyenne 20 après un repli calme.', invalidation: 'Clôture sous 95.', setup: 'Pullback', strategyVersion: 1,
};
const base: Pick<LabTrade, 'currency' | 'side' | 'qty' | 'entryPrice' | 'commissions' | 'decision' | 'review' | 'setup' | 'mistakes' | 'bracket' | 'closeTurn' | 'changesFrom'> = { currency: 'EUR', side: 'LONG', qty: 20, entryPrice: 100, commissions: 6, decision: null, review: null, setup: 'Pullback', mistakes: [], bracket: 'b1', closeTurn: null, changesFrom: null };
// Stopped out after its stop was trailed: the stop rebuilt from the measured risk, the move logged, a tick of slippage.
const STOPPED: LabTrade = {
  ...base, id: 't1', symbol: 'AIR', openedAt: day(5), closedAt: day(14), exitPrice: 103.9, pnl: 72, r: 0.72, plan: PLAN, exit: 'stop', risk: 100, slippage: 2, excursion: { bars: 8, adverse: 3, favourable: 9 },
  decision: { ...PLAN, stop: 95, target: 115, riskPct: 1, side: 'LONG', at: day(4) } as unknown as LabTrade['decision'],
  steps: [
    { kind: 'placed', at: day(4), orderType: 'LMT', price: 100, qty: 20, stop: 95, stopSource: 'risk', target: 115, targetSource: 'order' },
    { kind: 'fill', at: day(5), role: 'entry', close: false, orderType: 'LMT', orderPrice: 100, qty: 20, price: 100, commission: 3, slippage: 0, gap: false, partial: false, add: false },
    { kind: 'change', at: day(11), role: 'stop', change: 'price', before: 95, after: 104, rebuilt: false },
    { kind: 'fill', at: day(14), role: 'stop', close: false, orderType: 'STP', orderPrice: 104, qty: 20, price: 103.9, commission: 3, slippage: 0.1, gap: false, partial: false, add: false },
  ],
};
// Closed by Hermes, orders older than the change log: a move known only by its result, the turn he closed it in.
const CLOSED: LabTrade = {
  ...base, id: 't2', symbol: 'MC', openedAt: day(6), closedAt: day(20), entryPrice: 50, exitPrice: 53, pnl: 54, r: 1.1, risk: 40, slippage: 1, exit: 'closed', excursion: { bars: 10, adverse: 1, favourable: 4 }, changesFrom: day(18),
  plan: { ...PLAN, placedAt: day(5), entry: 50, reference: 50, stop: 48, stopSource: 'placed', target: 56, targetSource: 'placed' },
  closeTurn: { n: 7, summary: 'Momentum perdu, je sors avant le rapport.', notes: ['Clôture de MC : la cassure n’a pas tenu.'] },
  steps: [
    { kind: 'placed', at: day(5), orderType: 'LMT', price: 50, qty: 20, stop: 48, stopSource: 'placed', target: 56, targetSource: 'placed' },
    { kind: 'fill', at: day(6), role: 'entry', close: false, orderType: 'LMT', orderPrice: 50, qty: 20, price: 50, commission: 3, slippage: 0, gap: false, partial: false, add: false },
    { kind: 'change', at: null, role: 'stop', change: 'price', before: 48, after: 50, rebuilt: false },
    { kind: 'close', at: day(19) },
    { kind: 'fill', at: day(20), role: 'target', close: true, orderType: 'MKT', orderPrice: null, qty: 20, price: 53, commission: 3, slippage: 0.05, gap: false, partial: false, add: false },
  ],
};
// Its entry order is not in the ledger: every figure of the plan is missing, and said so.
const UNKNOWN: LabTrade = { ...base, id: 't3', symbol: 'OR', openedAt: day(22), closedAt: null, exitPrice: null, pnl: null, r: null, plan: null, steps: [], exit: 'open', risk: null, slippage: 0, excursion: null, bracket: null };

describe('the lab trades', () => {
  afterEach(cleanup);

  it('lists each trade with its initial stop, its risk and why it left, the rebuilt and the missing said as such', () => {
    render(<TradesBlock run={RUN} trades={[STOPPED, CLOSED, UNKNOWN]} sessions={sessions} />);
    for (const name of ['Stop initial', 'Risque', 'Raison']) expect(screen.getByRole('columnheader', { name })).toBeTruthy();
    const stopped = screen.getByRole('button', { name: 'AIR' }).closest('tr')!;
    expect(stopped.textContent).toMatch(/reconstitué95,001 %103,90Stop/);
    expect(within(stopped).getByText('reconstitué').getAttribute('title')).toMatch(/avant le 12 déc\. 2026.*risque que le garde a mesuré/);
    expect(within(screen.getByRole('button', { name: 'MC' }).closest('tr')!).queryByText('reconstitué')).toBeNull();
    expect(within(screen.getByRole('button', { name: 'MC' }).closest('tr')!).getByText('Clôturé').getAttribute('title')).toMatch(/Clôturé par Hermes/);
    const unknown = screen.getByRole('button', { name: 'OR' }).closest('tr')!;
    expect(within(unknown).getAllByTitle(/L’ordre d’entrée de ce trade n’est pas dans le registre/)).toHaveLength(2);
    expect(within(unknown).getByText('Ouvert')).toBeTruthy();
  });

  it('opens a trade in full: its plan and how its size follows from the risk, its management, its exit and its result', () => {
    render(<TradesBlock run={RUN} trades={[STOPPED, CLOSED, UNKNOWN]} sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: 'AIR' }));
    const dialog = screen.getByRole('dialog', { name: 'Trade AIR' });
    const text = dialog.textContent!;
    // The plan: the order, the stop rebuilt and why, the target, the risk in % and in money, the size worked out.
    expect(text).toContain('Limite 100,00');
    expect(text).toMatch(/Stop initial95,00reconstitué5,00 de l’entrée, 5 %/);
    expect(text).toMatch(/Objectif initial115,00reconstituéà 3,0 R du risque/);
    expect(text).toMatch(/1 % de la NAV, soit 100\s€/);
    expect(text).toMatch(/⌊ 1 % × 10\s000\s€ ÷ 5,00 ⌋ = 20/);
    expect(text).toContain('Retour sur la moyenne 20 après un repli calme.');
    expect(text).toContain('Clôture sous 95.');
    // The management, dated: the trailed stop, then the stop hit with its tick of slippage.
    expect(text).toContain('Stop déplacé : 95,00 → 104,00');
    expect(text).toContain('Stop touché : vente 20 à 103,90');
    expect(text).toContain('glissement 0,10 par action');
    expect(text).toContain('Chaque déplacement et chaque annulation de Hermes est gardé avec sa séance.');
    // The result: net of commissions, the slippage said to be in the prices, R and the excursions with how.
    expect(text).toMatch(/6\s€ de commissions déduites ; 2\s€ de glissement, déjà dans les prix d’exécution\./);
    expect(text).toMatch(/1 R = 100\s€ : de l’entrée moyenne au stop prévu, pour 20 actions\. R du schéma : distance de prix ; résultat : net des commissions\./);
    expect(text).toMatch(/Pire : -0,6 R · -3,00 · -3 %/);
    expect(text).toMatch(/Meilleur : \+1,8 R · 9,00 · \+9 %/);
    expect(text).toContain('l’ordre des prix dans la journée n’est pas connu');

    fireEvent.click(within(dialog).getByRole('radio', { name: 'Sur son graphique' }));
    expect(within(dialog).getByTestId('lab-chart').textContent).toBe('t1');
    expect(dialog.textContent).toContain('Les tracés de Hermes liés à ce trade ont été effacés à sa clôture');
  });

  it('shows a move it knows only by its result undated, and the note Hermes wrote in the turn he closed the trade', () => {
    render(<TradesBlock run={RUN} trades={[STOPPED, CLOSED, UNKNOWN]} sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: 'Graphique du trade MC' }));
    const dialog = screen.getByRole('dialog', { name: 'Trade MC' });
    expect(within(dialog).getByTestId('lab-chart').textContent).toBe('t2');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Le trade en entier' }));
    const text = dialog.textContent!;
    expect(text).toMatch(/date inconnueStop déplacé : 48,00 → 50,00Date non enregistrée/);
    expect(text).toMatch(/Les changements d’ordres de ce trade ne sont gardés que depuis le 18 mars 2024 à l’horloge du run/);
    expect(text).toContain('Hermes demande la clôture au marché, à l’ouverture suivante');
    expect(text).toContain('Clôture exécutée à l’ouverture : vente 20 à 53,00');
    expect(text).toContain('Écrit par Hermes au tour 7, celui où il a envoyé la clôture :');
    expect(text).toContain('Momentum perdu, je sors avant le rapport.');
    expect(text).toContain('la cassure n’a pas tenu');
    expect(text).not.toContain('reconstitué');
  });

  it('says what it cannot know of a trade whose entry order is missing, never an estimate', () => {
    render(<TradesBlock run={RUN} trades={[UNKNOWN]} sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: 'OR' }));
    const text = screen.getByRole('dialog', { name: 'Trade OR' }).textContent!;
    expect(text).toContain('L’ordre d’entrée de ce trade n’est pas dans le registre : ni plan, ni thèse.');
    expect(text).toContain('Aucune bougie du run entre l’entrée et la sortie, ou une entrée inconnue.');
    expect(text).toContain('Sans stop prévu connu, pas de R.');
    expect(text).toContain('Horloge du run : position encore ouverte.');
  });
});
