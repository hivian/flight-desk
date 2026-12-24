// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, WorkingOrder } from '../../../shared/schemas.ts';
import { tickRule } from '../../../shared/risk.ts';
import { CancelOrderDialog } from '../ticket/CancelOrderDialog.tsx';
import { MergeOrdersDialog } from './MergeOrdersDialog.tsx';
import { OrderEdit } from './OrderEdit.tsx';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const order = (patch: Partial<WorkingOrder>): WorkingOrder => ({ id: 's1', symbol: 'AIR', action: 'SELL', role: 'stop', price: 149, qty: 30, ownedByDesk: true, bracket: 'b1', ...patch });
const account = (orders: WorkingOrder[], held = 30) =>
  ({ mode: 'paper', simulated: false, orders, positions: [{ symbol: 'AIR', currency: 'EUR', qty: held, avgCost: 150, marketPrice: 152, tracked: true }] }) as unknown as Account;

describe('order dialogs', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks before cancelling a stop, says the target that goes with it and the shares left without stop', () => {
    const stop = order({});
    const target = order({ id: 't1', role: 'target', price: 160 });
    const onConfirm = vi.fn();
    render(<CancelOrderDialog order={stop} account={account([stop, target])} tickOf={tickOf} onConfirm={onConfirm} onClose={() => undefined} />);
    expect(screen.getByRole('heading').textContent).toBe('Supprimer le stop AIR ?');
    expect(screen.getByText(/Stop de 30 actions à 149,00\. Compte démo\./)).toBeTruthy();
    expect(screen.getByText(/L'objectif lié de 30 est annulé aussi/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('30 actions AIR resteront sans stop.');
    fireEvent.click(screen.getByRole('button', { name: /Supprimer/ }));
    expect(onConfirm).toHaveBeenCalledWith(stop);
  });

  it('asks before merging two stops, says the leg cancelled with the one dropped and the target too small after', () => {
    const from = order({ id: 's1', qty: 10, bracket: 'b1' });
    const into = order({ id: 's2', qty: 20, bracket: 'b2' });
    const fromTarget = order({ id: 't1', role: 'target', qty: 10, bracket: 'b1' });
    const intoTarget = order({ id: 't2', role: 'target', qty: 20, bracket: 'b2' });
    const onConfirm = vi.fn();
    render(<MergeOrdersDialog merge={{ from, into }} account={account([from, into, fromTarget, intoTarget])} tickOf={tickOf} onConfirm={onConfirm} onClose={() => undefined} />);
    expect(screen.getByRole('heading').textContent).toBe('Fusionner en un stop de 30 ?');
    expect(screen.getByText(/L'objectif lié à l’ordre de 10 actions est annulé avec lui/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/L'objectif de 20 actions, en s’exécutant, annulera cet ordre/);
    fireEvent.click(screen.getByRole('button', { name: /^Fusionner/ }));
    expect(onConfirm).toHaveBeenCalledWith({ from, into });
  });

  it('changes a stop’s price and quantity at IBKR, warns of shares left unguarded, and says a refusal', async () => {
    const asked: unknown[] = [];
    let refuse = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        asked.push(JSON.parse(init.body as string));
        return refuse ? new Response(JSON.stringify({ error: 'Prix hors du pas de cotation.' }), { status: 400 }) : new Response(null, { status: 204 });
      }),
    );
    const onDone = vi.fn();
    const onClose = vi.fn();
    const onCancelOrder = vi.fn();
    render(<OrderEdit order={order({})} account={account([], 40)} tickOf={tickOf} onDone={onDone} onCancelOrder={onCancelOrder} onClose={onClose} />);
    const apply = screen.getByRole('button', { name: 'Appliquer chez IBKR' });
    expect(apply).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Prix'), { target: { value: '148,519' } });
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '20' } });
    expect(screen.getByText('Ce stop ne protégera que 20 des 40 actions.')).toBeTruthy();
    fireEvent.click(apply);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ ok: true, text: 'Stop de AIR modifié chez IBKR.' }));
    expect(asked).toEqual([{ price: 148.52 }, { qty: 20 }]);
    expect(onClose).toHaveBeenCalled();

    // Opened again, as the chart does: a refusal keeps it open, on its reason.
    cleanup();
    render(<OrderEdit order={order({})} account={account([], 40)} tickOf={tickOf} onDone={onDone} onCancelOrder={onCancelOrder} onClose={onClose} />);
    refuse = true;
    fireEvent.change(screen.getByLabelText('Prix'), { target: { value: '147' } });
    fireEvent.click(screen.getByRole('button', { name: 'Appliquer chez IBKR' }));
    await waitFor(() => expect(onDone).toHaveBeenLastCalledWith({ ok: false, text: 'Prix hors du pas de cotation.' }));
    fireEvent.click(screen.getByRole('button', { name: "Supprimer l'ordre" }));
    expect(onCancelOrder).toHaveBeenCalledWith('s1');
  });

  it('says whether an order fills outside regular hours, and how to get it otherwise, without a switch IBKR would drop', () => {
    render(<OrderEdit order={order({ id: 't1', role: 'target', price: 160, orderType: 'LMT' })} account={account([], 40)} tickOf={tickOf} onDone={() => undefined} onCancelOrder={() => undefined} onClose={() => undefined} extendedHours />);
    expect(screen.getByText(/en séance seulement/)).toBeTruthy();
    expect(screen.getByText(/supprime-le et repasse-le en ordre simple/)).toBeTruthy();
    expect(screen.queryByLabelText('Hors séance')).toBeNull();
    cleanup();
    render(<OrderEdit order={order({ orderType: 'STP' })} account={account([], 40)} tickOf={tickOf} onDone={() => undefined} onCancelOrder={() => undefined} onClose={() => undefined} extendedHours />);
    expect(screen.getByText(/ne protège pas hors séance.*remplace-le par un stop limite/)).toBeTruthy();
    cleanup();
    render(<OrderEdit order={order({ orderType: 'STPLMT', limitPrice: 147.5, outsideRth: true })} account={account([], 40)} tickOf={tickOf} onDone={() => undefined} onCancelOrder={() => undefined} onClose={() => undefined} extendedHours />);
    expect(screen.getByText(/Stop limite · limite 147,50 · exécutable aussi hors séance/)).toBeTruthy();
    cleanup();
    // A stock with no extended hours (Euronext): no word of a session.
    render(<OrderEdit order={order({ orderType: 'LMT' })} account={account([], 40)} tickOf={tickOf} onDone={() => undefined} onCancelOrder={() => undefined} onClose={() => undefined} />);
    expect(screen.queryByText(/séance/)).toBeNull();
  });

  it('warns that a target smaller than the position will cancel its stop once filled', () => {
    render(<OrderEdit order={order({ id: 't1', role: 'target', price: 160 })} account={account([], 40)} tickOf={tickOf} onDone={() => undefined} onCancelOrder={() => undefined} onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Actions'), { target: { value: '25' } });
    expect(screen.getByText(/cet objectif annulera son stop chez IBKR : 15 actions resteront sans stop/)).toBeTruthy();
  });
});
