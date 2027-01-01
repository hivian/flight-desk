import { describe, expect, it } from 'vitest';
import type { PlaceOrderResult } from './place-order.ts';
import type { OrderChangeResult } from './order-changes.ts';
import { CHANGE_STATUS, changeError, orderResponse, STATUS } from './trading-routes.ts';

// What the trader reads for each outcome of an order and of a change: one message each, the status the page acts on.
const placed: PlaceOrderResult = { kind: 'placed', brokerOrderId: 'b', checks: [], replayed: false };
const outcomes: [PlaceOrderResult, RegExp][] = [
  [{ kind: 'invalid', issue: 'UNKNOWN_SYMBOL', symbol: 'ZZZ' }, /Unknown symbol: ZZZ/],
  [{ kind: 'invalid', issue: 'CHART_ONLY', symbol: 'ES1!' }, /ES1!/],
  [{ kind: 'invalid', issue: 'OFF_TICK', level: 'stop', tick: 0.05 }, /0\.05/],
  [{ kind: 'invalid', issue: 'AGAINST_POSITION', symbol: 'AIR', held: 30 }, /AIR/],
  [{ kind: 'invalid', issue: 'LEGS_ON_EXIT' }, /takes no|no attached|takes neither/],
  [{ kind: 'invalid', issue: 'STOP_WRONG_SIDE' }, /stop/i],
  [{ kind: 'conflict' }, /This submission key already served another order\./],
  [{ kind: 'wrong_account', ordered: 'live' }, /live account/],
  [{ kind: 'wrong_account', ordered: 'paper' }, /demo account/],
  [{ kind: 'wrong_account', ordered: 'sim' }, /\(simulation\)/],
  [{ kind: 'stale' }, /Order from another day, not resent: IBKR can no longer say whether it was already sent\./],
  [{ kind: 'offline' }, /disconnected/],
  [{ kind: 'positions_unknown' }, /./],
  [{ kind: 'market', refusal: { kind: 'STOP_CROSSED', side: 'LONG', last: 100 } }, /was not sent/],
  [{ kind: 'no_price', orderType: 'MKT' }, /A market order/],
  [{ kind: 'no_price', orderType: 'STP' }, /A stop entry/],
  [{ kind: 'cap', notional: 50_000, cap: 10_000, currency: 'EUR' }, /beyond the cap/],
  [{ kind: 'locked', reached: [{ kind: 'TRADES_PER_DAY', measured: 5, limit: 4, state: 'breached' }] }, /^Day lock \(limit of 4 trades a day reached\)/],
  [{ kind: 'refused', reason: 'margin', journalError: null }, /IBKR refused the order \(margin\)/],
  [{ kind: 'refused', reason: 'margin', journalError: 'disk full' }, /disk full/],
  [{ kind: 'broker_error', reason: 'timeout', journalError: null }, /did not confirm the order \(timeout\).*will not be placed twice/],
  [{ kind: 'broker_error', reason: 'timeout', journalError: 'disk full' }, /disk full/],
  [{ kind: 'invalid', issue: 'ODD_LOT', symbol: '1810.HKD', lot: 200 }, /200/],
  [{ kind: 'invalid', issue: 'CRYPTO_ORDER_TYPE' }, /cryptocurrency/i],
  [{ kind: 'invalid', issue: 'CRYPTO_LEGS' }, /cryptocurrency/i],
  [{ kind: 'invalid', issue: 'CRYPTO_AMOUNT' }, /for an amount/i],
  [{ kind: 'exit_refused', reason: 'No AIR position to close.' }, /^No AIR position to close\.$/],
  [{ kind: 'exit_unconfirmed', reason: 'timeout' }, /Closing not confirmed \(timeout\): check the position/],
  // The trader must know which it is: his stop is back, or the position has none.
  [{ kind: 'pair_failed', reason: 'margin', what: 'stop', price: 149, restored: true }, /The stop alone is back in place, at 149/],
  [{ kind: 'pair_failed', reason: 'margin', what: 'stop', price: 149, restored: false }, /unprotected, place a new stop/],
  [{ kind: 'rest_failed', reason: 'margin', what: 'stop', price: 149, qty: 20 }, /the other 20 shares \(margin\): place it again at 149/],
];

describe('order outcomes as the page reads them', () => {
  it.each(outcomes)('%o says it in one message', (result, said) => {
    const body = orderResponse(result, 'LONG') as { error: string };
    expect(body.error).toMatch(said);
    expect(STATUS[result.kind]).toBeGreaterThanOrEqual(400);
  });

  it('gives back a placed order as it is, without its kind', () => {
    expect(orderResponse(placed, 'LONG')).toEqual({ brokerOrderId: 'b', checks: [], replayed: false });
    expect(STATUS.placed).toBe(200);
    // A refusal before IBKR says the order did not leave: the page offers no resend.
    expect(orderResponse({ kind: 'refused', reason: 'x', journalError: null }, 'LONG')).toMatchObject({ notPlaced: true });
  });

  it('names the Simulation in its own refusals, and offers no resend where one would place a second order', () => {
    expect((orderResponse({ kind: 'refused', reason: 'margin', journalError: null }, 'LONG', true) as { error: string }).error).toMatch(/^The Simulation refused the order \(margin\)/);
    // The pair is at the broker, only its rest is not: sent again, the order would be placed twice.
    expect(orderResponse({ kind: 'rest_failed', reason: 'x', what: 'stop', price: 149, qty: 20 }, 'LONG')).toMatchObject({ notPlaced: false });
    expect(orderResponse({ kind: 'exit_unconfirmed', reason: 'x' }, 'LONG')).not.toHaveProperty('notPlaced');
  });

  it('says each outcome of a change, nothing when it is done', () => {
    const changes: [OrderChangeResult, RegExp | undefined][] = [
      [{ kind: 'done' }, undefined],
      [{ kind: 'unknown_order' }, /not found/],
      [{ kind: 'not_owned' }, /outside the desk/],
      [{ kind: 'off_tick', tick: 0.02 }, /not on the tick size/],
      [{ kind: 'refused', reason: 'Too late.' }, /Too late/],
      [{ kind: 'broker_error', reason: 'timeout' }, /did not confirm \(timeout\)/],
    ];
    for (const [result, said] of changes) {
      const body = changeError(result);
      if (said) expect(body!.error).toMatch(said);
      else expect(body).toBeUndefined();
    }
    expect(CHANGE_STATUS).toEqual({ done: 204, unknown_order: 404, not_owned: 403, off_tick: 400, refused: 409, broker_error: 503 });
  });
});
