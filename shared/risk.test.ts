import { dayLockMessage, marketRefusalMessage } from './copy.ts';
import { describe, expect, it } from 'vitest';
import { planIssueMessage } from './copy.ts';
import {
  breachedKinds,
  checks,
  dayLock,
  distanceInView,
  distancePct,
  evaluateOrder,
  exposure,
  flipSide,
  isOnTick,
  planAt,
  planIssue,
  positionPnl,
  quantityFor,
  roundToTick,
  sizePlan,
  rebased,
  sizingFor,
  tickAt,
  tickDecimals,
  tickRule,
  marketRefusal,
  type Plan,
} from './risk.ts';
import type { Account, LimitConfig } from './schemas.ts';

const long: Plan = { side: 'LONG', entry: 100, stop: 98, target: 106 };
const sizing = { riskPct: 0.5, nav: 50_000, fxToBase: 1 };

describe('ticks', () => {
  it('counts the decimals of a tick', () => {
    expect([0.01, 0.2, 0.02, 1].map(tickDecimals)).toEqual([2, 1, 2, 0]);
  });

  it('rounds to the nearest tick without float noise', () => {
    expect(roundToTick(158.555, 0.01)).toBe(158.56);
    expect(roundToTick(642.29, 0.2)).toBe(642.2);
    expect(roundToTick(152.371, 0.02)).toBe(152.38);
  });

  it('tells whether a price sits on the tick grid', () => {
    expect(isOnTick(152.36, 0.02)).toBe(true);
    expect(isOnTick(152.37, 0.02)).toBe(false);
    expect(isOnTick(158.555, 0.01)).toBe(false);
  });

  const euronextBands = [
    { lowEdge: 0, increment: 0.0001 },
    { lowEdge: 100, increment: 0.02 },
    { lowEdge: 50, increment: 0.01 },
    { lowEdge: 500, increment: 0.2 },
  ];

  it('picks the increment of the price band the price falls in', () => {
    expect(tickAt(euronextBands, 152.36)).toBe(0.02);
    expect(tickAt(euronextBands, 58.12)).toBe(0.01);
    expect(tickAt(euronextBands, 642.2)).toBe(0.2);
    expect(tickAt([], 10)).toBeNull();
  });

  it('falls back to the instrument tick when no band applies', () => {
    expect(tickRule({ tickBands: euronextBands, minTick: 0.05 })(152)).toBe(0.02);
    expect(tickRule({ tickBands: [], minTick: 0.05 })(152)).toBe(0.05);
  });
});

describe('planIssue', () => {
  it('accepts a coherent long and short', () => {
    expect(planIssue(long)).toBeNull();
    expect(planIssue({ side: 'SHORT', entry: 100, stop: 102, target: 94 })).toBeNull();
  });

  it('flags a stop or a target on the wrong side', () => {
    expect(planIssue({ ...long, stop: 101 })).toBe('STOP_WRONG_SIDE');
    expect(planIssue({ side: 'SHORT', entry: 100, stop: 99, target: 94 })).toBe('STOP_WRONG_SIDE');
    expect(planIssue({ ...long, target: 99 })).toBe('TARGET_WRONG_SIDE');
  });

  it('takes a stop past the entry as an incoherent plan, whatever the position: the box and the ticket say the same', () => {
    expect(planIssue({ ...long, stop: 103 })).toBe('STOP_WRONG_SIDE');
    expect(sizePlan({ ...long, stop: 103 }, { riskPct: 1, nav: 10_000, fxToBase: 1, shares: 10 })).toBeNull();
  });

  it('flags a missing or non-positive price', () => {
    expect(planIssue({ ...long, entry: Number.NaN })).toBe('MISSING_PRICE');
    expect(planIssue({ ...long, stop: 0 })).toBe('NON_POSITIVE_PRICE');
  });

  it('words each issue for the side of the plan', () => {
    expect(planIssueMessage('STOP_WRONG_SIDE', 'LONG')).toBe("Le stop doit être sous l'entrée.");
    expect(planIssueMessage('STOP_WRONG_SIDE', 'SHORT')).toBe("Le stop doit être au-dessus de l'entrée.");
    expect(planIssueMessage('TARGET_WRONG_SIDE', 'SHORT')).toBe("L'objectif doit être sous l'entrée.");
  });
});

describe('planAt', () => {
  it('places stop and target at the given distances, on the tick grid', () => {
    expect(planAt(152.37, 'LONG', { stopPct: 1.5, targetPct: 3.5 }, () => 0.02)).toEqual({
      side: 'LONG',
      entry: 152.38,
      stop: 150.08,
      target: 157.7,
    });
    expect(planAt(100, 'SHORT', { stopPct: 2, targetPct: 4 }, () => 0.01)).toEqual({
      side: 'SHORT',
      entry: 100,
      stop: 102,
      target: 96,
    });
  });
});

describe('flipSide', () => {
  const fallback = { stopPct: 1.5, targetPct: 3.5 };

  it('mirrors stop and target around the entry', () => {
    expect(flipSide(long, 'SHORT', fallback, () => 0.01)).toEqual({ side: 'SHORT', entry: 100, stop: 102, target: 94 });
  });

  it('falls back to default distances when the mirror would give a negative price', () => {
    const farTarget: Plan = { side: 'LONG', entry: 10, stop: 9, target: 25 };
    expect(flipSide(farTarget, 'SHORT', fallback, () => 0.01)).toEqual({ side: 'SHORT', entry: 10, stop: 10.15, target: 9.65 });
  });

  it('keeps the plan when the side does not change', () => {
    expect(flipSide(long, 'LONG', fallback, () => 0.01)).toBe(long);
  });
});

describe('sizing', () => {
  it('sizes the position so the stop costs the risk budget, rounded down', () => {
    expect(quantityFor(long, sizing)).toBe(125);
    expect(quantityFor(long, { ...sizing, fxToBase: 0.92 })).toBe(135);
  });

  it('takes the number of shares typed over the risk budget, whatever risk it makes', () => {
    expect(quantityFor(long, { ...sizing, shares: 7 })).toBe(7);
    // A stock traded by lots of 100 (Hong Kong's board lots): rounded down to the lot.
    expect(quantityFor(long, { ...sizing, lot: 100 })).toBe(100);
    expect(sizePlan(long, { ...sizing, shares: 250 })?.riskPct).toBeCloseTo(2 * sizing.riskPct);
  });

  it('returns zero when entry equals stop', () => {
    expect(quantityFor({ ...long, stop: 100 }, sizing)).toBe(0);
  });

  it('converts the plan into amounts in the base currency', () => {
    expect(exposure(long, 125, sizing)).toEqual({
      qty: 125,
      riskAmount: 250,
      riskPct: 0.5,
      rewardR: 3,
      rewardAmount: 750,
      notional: 12_500,
      notionalPct: 25,
    });
  });

  it('reads the sizing from the account in the instrument currency', () => {
    expect(sizingFor({ nav: 48_000, fxToBase: { EUR: 1, USD: 0.9, HKD: 0.11 } }, { currency: 'USD' }, 0.5)).toEqual({
      riskPct: 0.5,
      nav: 48_000,
      fxToBase: 0.9,
    });
  });

  it('converts a stock in francs or in pence at its rate, and sizes none in a currency without one', () => {
    const fxToBase = { EUR: 1, CHF: 1.06, GBP: 1.16, GBX: 0.0116 };
    // NESN at 80 CHF, a 2 CHF stop: 2.12 € a share at risk, 0.5 % of 100 000 € buys 235 shares.
    const nesn: Plan = { side: 'LONG', entry: 80, stop: 78, target: 86 };
    const francs = sizingFor({ nav: 100_000, fxToBase }, { currency: 'CHF' }, 0.5);
    expect(quantityFor(nesn, francs)).toBe(235);
    expect(exposure(nesn, 235, francs).riskAmount).toBeCloseTo(498.2);
    // VOD at 120 p and a 6 p stop sizes as at 1.20 £ and a 0.06 £ stop: the same shares, not a hundredth of them.
    const pence = quantityFor({ side: 'LONG', entry: 120, stop: 114, target: 132 }, sizingFor({ nav: 100_000, fxToBase }, { currency: 'GBX' }, 0.5));
    expect(pence).toBe(7183);
    expect(pence).toBe(quantityFor({ side: 'LONG', entry: 1.2, stop: 1.14, target: 1.32 }, sizingFor({ nav: 100_000, fxToBase }, { currency: 'GBP' }, 0.5)));
    // A currency the desk does not trade, or one IBKR has given no rate for yet: nothing to size.
    expect(quantityFor(nesn, sizingFor({ nav: 100_000, fxToBase }, { currency: 'SGD' }, 0.5))).toBe(0);
    expect(quantityFor(nesn, sizingFor({ nav: 100_000, fxToBase }, { currency: 'SEK' }, 0.5))).toBe(0);
  });

  it('rebases the rates to another currency: to the euro from an account kept in pounds', () => {
    const toEuro = rebased({ GBP: 1, EUR: 0.86, USD: 0.79 }, 'EUR');
    expect(toEuro.EUR).toBe(1);
    expect(toEuro.GBP).toBeCloseTo(1 / 0.86);
    expect(toEuro.USD).toBeCloseTo(0.79 / 0.86);
  });

  it('measures a level as a percentage away from the entry', () => {
    expect(distancePct(long, 'target')).toBeCloseTo(6);
    expect(distancePct(long, 'stop')).toBeCloseTo(-2);
  });

  it('sizes only a coherent plan', () => {
    expect(sizePlan(long, sizing)?.qty).toBe(125);
    expect(sizePlan({ ...long, stop: 101 }, sizing)).toBeNull();
  });
});

describe('positionPnl', () => {
  const fx = { EUR: 1, USD: 0.92, HKD: 0.11 };

  it('values a long position in base currency', () => {
    const pnl = positionPnl({ qty: 20, avgCost: 182.4, currency: 'USD' }, 190, fx);
    expect(pnl.amount).toBeCloseTo(7.6 * 20 * 0.92);
    expect(pnl.pct).toBeCloseTo((7.6 / 182.4) * 100);
  });

  it('gains on a short position when the price falls', () => {
    const pnl = positionPnl({ qty: -30, avgCost: 158.2, currency: 'EUR' }, 150, fx);
    expect(pnl.amount).toBeCloseTo(246);
    expect(pnl.pct).toBeCloseTo((8.2 / 158.2) * 100);
  });
});

describe('checks', () => {
  const account: Account = {
    mode: 'paper',
    connected: true,
    baseCurrency: 'EUR',
    nav: 50_000,
    grossPositionValue: 20_000,
    dayPnl: -250,
    tradesToday: 3,
    observation: null,
    openRiskPct: 1,
    marginCushion: 0.8,
    fxToBase: { EUR: 1, USD: 0.92, HKD: 0.11 },
    positions: [],
    orders: [],
  };
  const config: LimitConfig = {
    limits: {
      TRADE_RISK_PCT: 1,
      POSITION_PCT: 20,
      DAY_LOSS_PCT: 1.5,
      TRADES_PER_DAY: 4,
      MARGIN_CUSHION_PCT: 20,
    },
    nearRatio: 0.9,
  };

  it('projects the account after the order and grades each limit', () => {
    const { checks: result } = evaluateOrder(long, 125, account, 1, config);
    const byKind = Object.fromEntries(result.map((c) => [c.kind, [c.measured, c.state]]));
    expect(byKind).toEqual({
      TRADE_RISK_PCT: [0.5, 'ok'],
      POSITION_PCT: [25, 'breached'],
      DAY_LOSS_PCT: [1, 'ok'],
      TRADES_PER_DAY: [4, 'near'],
      MARGIN_CUSHION_PCT: [80, 'ok'],
    });
    expect(breachedKinds(result)).toEqual(['POSITION_PCT']);
  });

  it('adds what this trade can lose to the loss already taken today', () => {
    const at = (dayPnl: number) =>
      evaluateOrder(long, 125, { ...account, dayPnl }, 1, config).checks.find((c) => c.kind === 'DAY_LOSS_PCT')?.state;
    expect(at(0)).toBe('ok');
    expect(at(-500)).toBe('near');
    expect(at(-505)).toBe('breached');
    expect(at(400)).toBe('ok');
  });

  it('reads the margin reserve as a floor', () => {
    const at = (marginCushion: number) =>
      evaluateOrder(long, 1, { ...account, marginCushion }, 1, config).checks.find((c) => c.kind === 'MARGIN_CUSHION_PCT')?.state;
    expect(at(0.5)).toBe('ok');
    expect(at(0.21)).toBe('near');
    expect(at(0.19)).toBe('breached');
    expect(at(Number.NaN)).toBe('breached');
  });

  it('locks the day, the lock on, once its loss or its trades reach their limit; never in the month of observation', () => {
    const locked = { ...config, dayLock: true };
    const kinds = (patch: Partial<Account>, limits: LimitConfig = locked) => dayLock({ ...account, ...patch }, limits).map((c) => c.kind);
    // The lock off: the day lost, nothing held.
    expect(kinds({ tradesToday: 4, dayPnl: -1000 }, config)).toEqual([]);
    expect(kinds({})).toEqual([]);
    // The order's own risk aside: a day 1 % down is not lost, 1.6 % is; the fourth trade done, a fifth is one too many.
    expect(kinds({ dayPnl: -500 })).toEqual([]);
    expect(kinds({ dayPnl: -800 })).toEqual(['DAY_LOSS_PCT']);
    expect(kinds({ tradesToday: 4 })).toEqual(['TRADES_PER_DAY']);
    // A day's loss unknown counts as reached, as every limit fails closed.
    expect(kinds({ dayPnl: Number.NaN })).toEqual(['DAY_LOSS_PCT']);
    expect(kinds({ tradesToday: 4, observation: { since: 0, until: Number.MAX_SAFE_INTEGER } })).toEqual([]);
    expect(dayLockMessage(dayLock({ ...account, tradesToday: 4 }, locked))).toBe(
      'Verrou du jour (limite de 4 trades par jour atteinte) : aucun nouvel ordre d’entrée avant minuit, heure de Paris. Sorties, stops et annulations restent permis.',
    );
    expect(dayLockMessage(dayLock({ ...account, dayPnl: -800 }, locked))).toMatch(/^Verrou du jour \(perte du jour de 1,6\s%, ta limite est 1,5\s%\)/);
    expect(dayLockMessage([])).toBeNull();
  });

  it('fails closed when a measure or a limit is missing', () => {
    const unknownFx = exposure(long, 125, { nav: 50_000, fxToBase: Number.NaN });
    const missingLimit = { ...config, limits: { ...config.limits, TRADES_PER_DAY: undefined as unknown as number } };
    expect(breachedKinds(checks(unknownFx, account, missingLimit))).toEqual(['TRADE_RISK_PCT', 'POSITION_PCT', 'DAY_LOSS_PCT', 'TRADES_PER_DAY']);
  });
});

describe('distanceInView', () => {
  // Visible prices from 90 to 110.
  const view = [90, 110] as const;
  const at = (d: ReturnType<typeof distanceInView>, price: number) => d && { stop: (d.stopPct / 100) * price, target: (d.targetPct / 100) * price };

  it('sizes the stop and the target to the prices on screen', () => {
    const d = at(distanceInView(view, 100, 'LONG'), 100);
    expect(d?.stop).toBeCloseTo(1.7);
    expect(d?.target).toBeCloseTo(4);
  });

  it('shrinks the stop and the target together when one side is short of room, never the risk alone', () => {
    // Near the top at 108: 2 of room above, 18 below; 85 % of it taken.
    const long = at(distanceInView(view, 108, 'LONG'), 108);
    expect(long?.target).toBeCloseTo(1.7);
    expect(long!.target / long!.stop).toBeCloseTo(4 / 1.7);
    const short = at(distanceInView(view, 108, 'SHORT'), 108);
    expect(short?.stop).toBeCloseTo(1.7);
    expect(short?.target).toBeCloseTo(4);
    // Near the bottom at 91: a long's stop has 0.85 below; its target keeps the proportion instead of its 4.
    const low = at(distanceInView(view, 91, 'LONG'), 91);
    expect(low?.stop).toBeCloseTo(0.85);
    expect(low!.target / low!.stop).toBeCloseTo(4 / 1.7);
  });

  it('has nothing to propose without a view, or with the price at the edge of the stop side', () => {
    expect(distanceInView(null, 100, 'LONG')).toBeNull();
    expect(distanceInView(view, 90, 'LONG')).toBeNull();
  });
});

describe('marketRefusal', () => {
  const plan = { side: 'LONG' as const, entry: 152, stop: 149, target: 160 };

  it('lets a plan go whose stop lies beyond the market and whose stop entry waits above it', () => {
    expect(marketRefusal({ ...plan, orderType: 'LMT' }, 151)).toBeNull();
    expect(marketRefusal({ ...plan, orderType: 'STP' }, 151)).toBeNull();
    expect(marketRefusal({ ...plan, orderType: 'MKT' }, null)).toBeNull();
  });

  it('refuses a stop the market has already crossed', () => {
    expect(marketRefusal({ ...plan, orderType: 'MKT' }, 148.5)).toEqual({ kind: 'STOP_CROSSED', side: 'LONG', last: 148.5 });
    expect(marketRefusal({ side: 'SHORT', entry: 100, stop: 103, target: 90, orderType: 'LMT' }, 103.2)).toMatchObject({ kind: 'STOP_CROSSED' });
    expect(marketRefusalMessage({ kind: 'STOP_CROSSED', side: 'LONG', last: 148.5 })).toMatch(/Le stop est déjà franchi, le cours est à 148,5/);
  });

  it('refuses a stop entry on the wrong side of the price: it would fill at once, above the plan', () => {
    expect(marketRefusal({ ...plan, orderType: 'STP' }, 153)).toEqual({ kind: 'STOP_ENTRY_PAST_PRICE', side: 'LONG', last: 153 });
    const short = marketRefusal({ side: 'SHORT', entry: 100, stop: 103, target: 90, orderType: 'STP' }, 99);
    expect(short && marketRefusalMessage(short)).toMatch(/Une vente stop au-dessus du cours partirait tout de suite au marché/);
  });
});
