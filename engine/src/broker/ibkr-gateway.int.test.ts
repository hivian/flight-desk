import { ConnectionState, IBApiTickType, SecType, type Contract, type ContractDetails, type IBApiNext, type OpenOrder, type Order, type Position } from '@stoqey/ib';
import { BehaviorSubject, Observable, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { positionPnl, quantityFor, sizingFor } from '../../../shared/risk.ts';
import { OrderRefused } from './gateway.ts';
import { IbkrGateway } from './ibkr-gateway.ts';

// The gateway against a fake IB API that answers as IB Gateway does: the paper account, Airbus on Euronext followed,
// orders that list as working once placed, positions and quotes pushed by the test. The real one is driven by the
// paper suites (*.paper.test.ts), on the IBKR demo account.
const ACCOUNT = 'DU1234567';
const AIR: Contract = { conId: 101, symbol: 'AIR', secType: SecType.STK, currency: 'EUR', primaryExch: 'SBF', exchange: 'SMART' };
const AIR_DETAILS = {
  contract: AIR,
  longName: 'AIRBUS SE',
  validExchanges: 'SMART,SBF',
  marketRuleIds: '26.26',
  minTick: 0.01,
  // Open all week round the clock: whatever the hour the tests run, a trade is in the regular session.
  liquidHours: Array.from({ length: 21 }, (_, i) => {
    const day = (ahead: number) => new Date(Date.now() + (i - 10 + ahead) * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
    return `${day(0)}:0000-${day(1)}:0000`;
  }).join(';'),
  timeZoneId: 'Europe/Paris',
  secIdList: [{ tag: 'ISIN', value: 'NL0000235190' }],
} as unknown as ContractDetails;
// Bitcoin at Zero Hash, its US venue and its European one, and London gold, as IBKR details them.
const detailsOf = (contract: Contract, longName: string) => ({ ...AIR_DETAILS, contract, longName, validExchanges: contract.exchange, marketRuleIds: '239', secIdList: [] }) as unknown as ContractDetails;
const BTC_US = detailsOf({ conId: 541686651, symbol: 'BTC', secType: SecType.CRYPTO, exchange: 'ZEROHASH', currency: 'USD' }, 'Bitcoin cryptocurrency');
const BTC_EU = detailsOf({ conId: 829325320, symbol: 'BTC', secType: SecType.CRYPTO, exchange: 'ZEROHASHE', currency: 'USD' }, 'Bitcoin cryptocurrency');
const GOLD = detailsOf({ conId: 69067924, symbol: 'XAUUSD', secType: SecType.CMDTY, exchange: 'SMART', currency: 'USD' }, 'London Gold');
// Vodafone in London: a contract in pounds, its prices in pence (IBKR's price magnifier).
const VOD: Contract = { conId: 102, symbol: 'VOD', secType: SecType.STK, currency: 'GBP', primaryExch: 'LSE', exchange: 'SMART' };
const VOD_DETAILS = { ...AIR_DETAILS, contract: VOD, longName: 'VODAFONE GROUP PLC', validExchanges: 'SMART,LSE', priceMagnifier: 100, secIdList: [] } as unknown as ContractDetails;
const bar = (day: number, close: number) => ({ time: String(Math.floor(Date.UTC(2026, 10, day, 16) / 1000)), open: close, high: close + 1, low: close - 1, close, volume: 1000 });
const ticks = (entries: [number, number][]) => ({ all: new Map(entries.map(([tick, value]) => [tick, { value }])) });

type Placed = { id: number; contract: Contract; order: Order };

class FakeIb {
  connectionState = new BehaviorSubject<ConnectionState>(ConnectionState.Disconnected);
  errorSubject = new Subject<{ reqId: number; code: number; error: Error }>();
  accounts = [ACCOUNT];
  reachable = true;
  clientId = 0;
  placed: Placed[] = [];
  // What the gateway asked, in order: the close must come after its legs' cancellation.
  log: string[] = [];
  open: OpenOrder[] = [];
  executions: { contract: Contract; execution: Record<string, unknown> }[] = [];
  refuse = false;
  // As IBKR does when asked: a leg of a bracket refused while the others are taken (its STP leg), a change of a
  // standing order refused (error 201, the order as it was), a stop that fills as its cancel arrives (the shares
  // filled; the whole of it, IBKR answers 10148 "cannot be cancelled, state: Filled").
  refuseStop = false;
  refuseChange = false;
  fillOnCancel = new Map<number, number>();
  // A cancel IBKR refuses, the order standing.
  refuseCancel = false;
  // As IBKR does with an OCA pair: a leg cancelled takes the other with it, both gone from the list.
  cancelTakesSibling = false;
  positions = new BehaviorSubject<{ all: Map<string, Position[]> }>({ all: new Map([[ACCOUNT, []]]) });
  #quotes = new Map<number, BehaviorSubject<ReturnType<typeof ticks>>>();
  matches: { contract: Contract }[] = [];
  // The contracts of a continuous future, as IBKR details them.
  futures: ContractDetails[] = [];
  // The searches asked, and the bars: of which contract, of what (trades, the middle of bid and ask), at which hours.
  searched: string[] = [];
  history: { conId?: number; what: string; useRth: number }[] = [];
  // The forex venue's pairs, as IBKR lists them (EUR.GBP, not GBP.EUR): any other is unknown to it.
  fx: Record<string, number> = {};
  disconnected = false;

  // As the real one, the states come after the call returns: the gateway is listening by then.
  connect(clientId: number) {
    this.clientId = clientId;
    setTimeout(() => {
      this.connectionState.next(ConnectionState.Connecting);
      this.connectionState.next(this.reachable ? ConnectionState.Connected : ConnectionState.Disconnected);
    });
  }
  disconnect() {
    this.disconnected = true;
    this.connectionState.next(ConnectionState.Disconnected);
  }
  getManagedAccounts = async () => this.accounts;
  getAccountSummary = () =>
    of({
      all: new Map([
        [
          ACCOUNT,
          new Map([
            ['NetLiquidation', new Map([['EUR', { value: '100000' }]])],
            ['GrossPositionValue', new Map([['EUR', { value: '1530' }]])],
            ['Cushion', new Map([['EUR', { value: '0.9' }]])],
            ['TotalCashValue', new Map([['EUR', { value: '98470' }]])],
          ]),
        ],
      ]),
    });
  getPnL = () => of({ dailyPnL: -120, unrealizedPnL: 50, realizedPnL: 10 });
  getAccountUpdates = () =>
    of({
      all: {
        value: new Map([
          [
            ACCOUNT,
            new Map([
              ['ExchangeRate', new Map([['EUR', { value: '1' }], ['USD', { value: '0.92' }]])],
              ['$LEDGER-CashBalance', new Map([['BASE', { value: '98470' }], ['USD', { value: '-1000' }], ['EUR', { value: '99390' }], ['HKD', { value: '0' }]])],
            ]),
          ],
        ]),
      },
    });
  getPositions = () => this.positions;
  getPnLSingle = (_account: string, _model: string, conId: number) => of(conId === VOD.conId ? { marketValue: 1250, position: 1000 } : { marketValue: 1530, position: 10 });
  getContractDetails = async (query: Contract & { secIdType?: string; secId?: string }) => {
    if (query.secIdType === 'ISIN') {
      if (query.secId !== 'NL0000235190') throw Object.assign(new Error('No security definition'), { code: 200 });
      return [AIR_DETAILS, { ...AIR_DETAILS, contract: { ...AIR, exchange: 'SBF' } }];
    }
    if (query.secType === SecType.CONTFUT) return this.futures;
    if (query.secType === SecType.CRYPTO) return query.symbol === 'BTC' ? [BTC_US, BTC_EU] : [];
    if (query.secType === SecType.CMDTY) return query.symbol === 'XAUUSD' ? [GOLD] : [];
    // No primary exchange of that name at IBKR: SMART is its routing.
    if (query.primaryExch === 'SMART') return [];
    if (query.symbol === 'VOD' || query.conId === VOD.conId) return [VOD_DETAILS];
    return query.symbol === 'AIR' || query.conId === AIR.conId ? [AIR_DETAILS] : [];
  };
  getMarketRule = async () => [{ lowEdge: 0, increment: 0.02 }];
  getHistoricalData = async (contract: Contract, end: string | undefined, _duration?: string, _size?: string, what?: string, useRth?: number) => {
    if (contract.secType === SecType.CASH) {
      const rate = this.fx[`${contract.symbol}.${contract.currency}`];
      if (rate === undefined || what !== 'MIDPOINT') throw Object.assign(new Error('No security definition has been found for the request'), { code: 200 });
      return [bar(13, rate)].map((b) => ({ ...b, close: rate }));
    }
    this.history.push({ conId: contract.conId, what: String(what), useRth: Number(useRth) });
    if (contract.conId === BTC_EU.contract.conId && what !== 'AGGTRADES') throw { error: new Error('Expected what to show is AGGTRADES, please use that instead of TRADES.') };
    if (contract.conId === GOLD.contract.conId && what === 'AGGTRADES') throw { error: new Error('Expected what to show is MIDPOINT, please use that instead of AGGTRADES.') };
    if (end) throw { error: new Error('HMDS query returned no data') };
    return [bar(12, 150.5), bar(13, 152.4)];
  };
  // The live bars, pushed by the test.
  live = new Subject<ReturnType<typeof bar>>();
  getHistoricalDataUpdates = () => this.live;
  setMarketDataType() {}
  // The shares to borrow (generic tick 236) come on a subscription of their own.
  getMarketData = (contract: Contract, generic?: string) => (generic === '236' ? of(ticks([[IBApiTickType.SHORTABLE, 3], [IBApiTickType.SHORTABLE_SHARES, 5000]])) : this.quotesOf(contract.conId!));
  quotesOf(conId: number) {
    const known = this.#quotes.get(conId) ?? new BehaviorSubject(ticks([[9, 151]]));
    this.#quotes.set(conId, known);
    return known;
  }
  // As IBApiNext does: every row once IBKR has sent them all, then more as the scan refreshes, until cancelled; or IBKR's
  // refusal.
  scans: unknown[] = [];
  scanRefusal: { code: number; error: Error } | null = null;
  getMarketScanner = (subscription: unknown) =>
    new Observable((subscriber) => {
      this.scans.push(subscription);
      this.log.push('scan');
      if (this.scanRefusal) subscriber.error(this.scanRefusal);
      else {
        const item = (rank: number, contract: Contract) => [rank, { rank, contract: { contract } }] as const;
        subscriber.next({ all: new Map([item(1, { conId: 999, symbol: 'D05', secType: SecType.STK, currency: 'SGD', exchange: 'SMART' }), item(0, { ...AIR, exchange: 'SMART', primaryExch: undefined })]) });
      }
      return () => this.log.push('scan-cancel');
    });
  getMatchingSymbols = async (query: string) => {
    this.searched.push(query);
    return this.matches;
  };
  getAllOpenOrders = async () => this.open.map((o) => ({ ...o, order: { ...o.order }, orderState: { ...o.orderState } }));
  getExecutionDetails = async () => this.executions;
  getCommissionReport = async () => [{ execId: 'x1', commission: 1.25, currency: 'EUR' }];
  getNextValidOrderId = async () => 1;
  placeOrder(id: number, contract: Contract, order: Order) {
    this.log.push(`place:${order.orderRef ?? ''}`);
    this.placed.push({ id, contract, order });
    if (this.refuseChange && this.open.some((o) => o.orderId === id)) {
      this.errorSubject.next({ reqId: id, code: 201, error: new Error('Order rejected - reason: price out of range') });
      return;
    }
    const refused = this.refuse || (this.refuseStop && order.orderType === 'STP');
    // At the market, filled at once: IBKR lists nothing of it, its fills tell.
    if (order.orderType === 'MKT' && !refused) {
      this.fill(id, contract, order, Number(order.totalQuantity));
      this.open = this.open.filter((o) => o.orderId !== id);
      this.hold(0);
      return;
    }
    const listed: OpenOrder = {
      orderId: id,
      contract,
      order: { ...order, clientId: this.clientId, permId: 5000 + id },
      orderState: { status: refused ? 'Inactive' : 'Submitted' },
      orderStatus: { remaining: order.totalQuantity },
    } as unknown as OpenOrder;
    this.open = [...this.open.filter((o) => o.orderId !== id), listed];
    if (refused) this.errorSubject.next({ reqId: id, code: 201, error: new Error('Order rejected - reason: margin') });
  }
  cancelOrder(id: number) {
    this.log.push(`cancel:${id}`);
    if (this.refuseCancel) {
      this.errorSubject.next({ reqId: id, code: 161, error: new Error('Cancel attempted when order is not in a cancellable state') });
      return;
    }
    const filling = this.fillOnCancel.get(id);
    const listed = this.open.find((o) => o.orderId === id);
    if (filling !== undefined && listed) {
      this.fill(id, listed.contract, listed.order, filling);
      const left = Number(listed.order.totalQuantity) - filling;
      this.hold(left);
      if (left <= 0) {
        this.open = this.open.filter((o) => o.orderId !== id);
        this.errorSubject.next({ reqId: id, code: 10148, error: new Error(`OrderId ${id} that needs to be cancelled can not be cancelled, state: Filled`) });
        return;
      }
    }
    if (this.cancelTakesSibling && listed) {
      this.open = this.open.filter((o) => o.orderId !== id && o.order.orderRef !== listed.order.orderRef);
      return;
    }
    this.open = this.open.map((o) => (o.orderId === id ? ({ ...o, orderState: { status: 'Cancelled' } } as OpenOrder) : o));
  }
  fill(id: number, contract: Contract, order: Order, shares: number) {
    this.executions.push({ contract, execution: { execId: `fill-${id}-${this.executions.length}`, orderId: id, permId: 5000 + id, orderRef: order.orderRef, side: String(order.action) === 'BUY' ? 'BOT' : 'SLD', shares, price: 150, time: '20261119-10:00:00' } });
  }
  hold(qty: number, contract: Contract = AIR) {
    const position = { account: ACCOUNT, contract, pos: qty, avgCost: 150 } as Position;
    this.positions.next({ all: new Map([[ACCOUNT, [position]]]), changed: new Map([[ACCOUNT, [position]]]) } as never);
  }
}

const gateways: IbkrGateway[] = [];
afterEach(() => {
  vi.useRealTimers();
  gateways.splice(0).forEach((g) => g.close());
});
// The clock moved on by hand, the timers left alone: past the minute an exit may cover more than the position.
const laterBy = (ms: number) => {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
  vi.setSystemTime(Date.now() + ms);
};
const open = async (ib = new FakeIb(), options: { failFast?: boolean; signal?: AbortSignal } = {}) => {
  const gateway = await IbkrGateway.connect({
    host: '127.0.0.1',
    port: 4002,
    clientId: 1,
    watchlist: [{ symbol: 'AIR', currency: 'EUR', primaryExchange: 'SBF' }],
    api: ib as unknown as IBApiNext,
    ...options,
  });
  gateways.push(gateway);
  return { gateway, ib };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('IBKR gateway', () => {
  it('opens the one account of the session, with its summary, P&L, exchange rates and positions', async () => {
    const ib = new FakeIb();
    ib.hold(10);
    const { gateway } = await open(ib);
    await settle();
    const account = gateway.account();
    expect(account).toMatchObject({ mode: 'paper', connected: true, baseCurrency: 'EUR', nav: 100000, dayPnl: -120, marginCushion: 0.9, positionsKnown: true });
    expect(account.fxToBase).toMatchObject({ EUR: 1, USD: 0.92 });
    expect(account.balances).toMatchObject({ cash: 98470, unrealizedPnl: 50, realizedPnl: 10 });
    // Each currency's cash, the base's first, its value in euros; the total and an empty currency left out.
    expect(account.cashByCurrency).toEqual([
      { currency: 'EUR', amount: 99390, base: 99390 },
      { currency: 'USD', amount: -1000, base: -920 },
    ]);
    expect(account.positions).toEqual([{ symbol: 'AIR', currency: 'EUR', qty: 10, avgCost: 150, marketPrice: 153, tracked: true }]);
    expect(gateway.accountId()).toBe(ACCOUNT);
  });

  it('takes the account in whatever currency IBKR keeps it, its rates to it, and asks the forex venue a rate its ledger lacks', async () => {
    const ib = new FakeIb();
    ib.getAccountSummary = () => of({ all: new Map([[ACCOUNT, new Map([['NetLiquidation', new Map([['GBP', { value: '80000' }]])]])]]) });
    ib.getAccountUpdates = () => of({ all: { value: new Map([[ACCOUNT, new Map([['ExchangeRate', new Map([['GBP', { value: '1' }], ['EUR', { value: '0.86' }]])]])]]) } });
    // Francs the account never held: IBKR lists GBP.CHF, the rate is its inverse.
    ib.fx = { 'GBP.CHF': 1.12 };
    const { gateway } = await open(ib);
    await settle();
    const account = gateway.account();
    expect(account).toMatchObject({ baseCurrency: 'GBP', nav: 80000 });
    expect(account.fxToBase).toMatchObject({ GBP: 1, EUR: 0.86, GBX: 0.01 });
    expect(account.fxToBase.CHF).toBeCloseTo(1 / 1.12);
    // No pair at the venue, no rate: a size in Australian dollars fails closed.
    expect(account.fxToBase.AUD).toBeUndefined();

    // A base the desk trades no stock in is still the account's.
    const singapore = new FakeIb();
    singapore.getAccountSummary = () => of({ all: new Map([[ACCOUNT, new Map([['NetLiquidation', new Map([['SGD', { value: '150000' }]])]])]]) });
    const { gateway: other } = await open(singapore);
    expect(other.account()).toMatchObject({ baseCurrency: 'SGD', nav: 150000 });
  });

  it('prices a London stock in pence: followed, sized, held and filled in GBX, a hundredth of the pound', async () => {
    const ib = new FakeIb();
    ib.getAccountUpdates = () => of({ all: { value: new Map([[ACCOUNT, new Map([['ExchangeRate', new Map([['EUR', { value: '1' }], ['GBP', { value: '1.16' }]])]])]]) } });
    const { gateway } = await open(ib);
    const vod = await gateway.follow({ symbol: 'VOD.GBP', currency: 'GBP', primaryExchange: 'LSE' });
    expect(vod).toMatchObject({ symbol: 'VOD.GBP', currency: 'GBX', exchange: 'LSE' });
    // Listed on SMART by the Simulation on real prices: found by its symbol and currency.
    expect(await gateway.follow({ symbol: 'AIR', currency: 'EUR', primaryExchange: 'SMART' })).toMatchObject({ symbol: 'AIR', exchange: 'SBF' });
    const account = gateway.account();
    expect(account.fxToBase.GBX).toBeCloseTo(0.0116);
    // 0.5 % of 100 000 € over a 6 p stop (0.0696 €): 7 183 shares, not 71.
    expect(quantityFor({ side: 'LONG', entry: 120, stop: 114, target: 132 }, sizingFor(account, vod, 0.5))).toBe(7183);
    // IBKR gives the position's cost and value in pounds: the desk's are in pence, as its quotes.
    ib.positions.next({ all: new Map([[ACCOUNT, [{ account: ACCOUNT, contract: VOD, pos: 1000, avgCost: 1.2 } as Position]]]) });
    await settle();
    expect(gateway.account().positions).toEqual([{ symbol: 'VOD.GBP', currency: 'GBX', qty: 1000, avgCost: 120, marketPrice: 125, tracked: true }]);
    expect(positionPnl(gateway.account().positions[0]!, 125, gateway.account().fxToBase).amount).toBeCloseTo(58); // £50 at 1.16
    // Its fill comes in pence: worth 1 200 £, 1 392 €.
    ib.executions = [{ contract: VOD, execution: { execId: 'v1', permId: 8, orderRef: 'ref-v', side: 'BOT', shares: 1000, price: 120, time: '20261119-10:00:00' } }];
    const [fill] = await gateway.executions();
    expect(fill).toMatchObject({ symbol: 'VOD.GBP', currency: 'GBX', qty: 1000, price: 120 });
    expect(fill!.qty * fill!.price * fill!.fxToBase).toBeCloseTo(1392);
  });

  it('drops a connection given up at once, its stocks still unanswered, its client id free for the next', async () => {
    const ib = new FakeIb();
    // IBKR restarting: the details asked never come.
    const details = vi.spyOn(ib, 'getContractDetails').mockReturnValue(new Promise(() => undefined));
    const given = new AbortController();
    const opening = open(ib, { signal: given.signal });
    await vi.waitFor(() => expect(details).toHaveBeenCalled());
    expect(ib.disconnected).toBe(false);
    given.abort(new Error('Login given up.'));
    expect(ib.disconnected).toBe(true);
    await expect(opening).rejects.toThrow('given up');
    // Given up before it began: IBKR is never asked.
    const never = new FakeIb();
    await expect(open(never, { signal: given.signal })).rejects.toThrow('given up');
    expect(never.clientId).toBe(0);
  });

  it('refuses a session managing several accounts or none, and a gateway nobody is logged into', async () => {
    const several = new FakeIb();
    several.accounts = [ACCOUNT, 'DU7654321'];
    await expect(open(several)).rejects.toThrow('manages 2 accounts');
    expect(several.disconnected).toBe(true);
    const none = new FakeIb();
    none.accounts = [];
    await expect(open(none)).rejects.toThrow('No IBKR account');
    const away = new FakeIb();
    away.reachable = false;
    await expect(open(away, { failFast: true })).rejects.toThrow('IB Gateway unreachable');
  });

  it('follows a stock with its tick, its ISIN and its quotes, and publishes each last price with its session', async () => {
    const { gateway, ib } = await open();
    expect(gateway.instruments()).toEqual([
      expect.objectContaining({ symbol: 'AIR', name: 'AIRBUS SE', currency: 'EUR', exchange: 'SBF', isin: 'NL0000235190', minTick: 0.02, quotes: 'realtime' }),
    ]);
    const quotes: unknown[] = [];
    gateway.onQuote((q) => quotes.push(q));
    ib.quotesOf(AIR.conId!).next(ticks([[4, 153.2], [9, 151], [45, Math.floor(Date.now() / 1000)]]));
    expect(quotes.at(-1)).toEqual({ symbol: 'AIR', last: 153.2, previousClose: 151, session: 'regular' });
    gateway.unfollow('AIR');
    expect(gateway.instruments()).toEqual([]);
  });

  it("scans a market once, cancels the scan after its rows, names each stock from its details, and says IBKR's refusal", async () => {
    const { gateway, ib } = await open();
    ib.log = [];
    // A listing in a currency the desk does not trade is left out.
    expect(await gateway.scan('TOP_PERC_GAIN', 'PARIS')).toEqual([{ rank: 1, symbol: 'AIR', name: 'AIRBUS SE', currency: 'EUR', exchange: 'SBF' }]);
    expect(ib.scans).toEqual([{ instrument: 'STK', locationCode: 'STK.EU.SBF', scanCode: 0, numberOfRows: 20, abovePrice: 1 }]);
    expect(ib.log).toEqual(['scan', 'scan-cancel']);
    await gateway.scan('HOT_BY_VOLUME', 'US');
    expect(ib.scans.at(-1)).toMatchObject({ locationCode: 'STK.US.MAJOR', scanCode: 43, abovePrice: 5 });
    ib.scanRefusal = { code: 162, error: new Error('API scanner subscription cancelled') };
    await expect(gateway.scan('MOST_ACTIVE', 'HK')).rejects.toThrow(/IBKR refuses this scan \(API scanner subscription cancelled\): .*market data subscription/);
  });

  it('asks IBKR once for the same history asked again before it answered, as a quarter and its live bar do', async () => {
    const { gateway, ib } = await open();
    ib.history = [];
    const [quarters, months] = await Promise.all([gateway.bars('AIR', '3M'), gateway.bars('AIR', '1M')]);
    expect(ib.history).toHaveLength(1);
    expect(months.length).toBeGreaterThan(0);
    expect(quarters.length).toBeGreaterThan(0);
    await gateway.bars('AIR', '1M');
    expect(ib.history).toHaveLength(2);
  });

  it('keeps a quote line only for the stocks it is told to quote, the others still followed', async () => {
    const { gateway, ib } = await open();
    const line = ib.quotesOf(AIR.conId!);
    expect(line.observed).toBe(true);
    const quotes: unknown[] = [];
    gateway.onQuote((q) => quotes.push(q));
    gateway.quoteOnly(new Set());
    expect(line.observed).toBe(false);
    line.next(ticks([[4, 154]]));
    expect(quotes).toEqual([]);
    expect(gateway.instruments().map((i) => i.symbol)).toEqual(['AIR']);
    gateway.quoteOnly(new Set(['AIR']));
    expect(line.observed).toBe(true);
    line.next(ticks([[4, 155]]));
    expect(quotes.at(-1)).toMatchObject({ symbol: 'AIR', last: 155 });
  });

  it('reads the bars of a stock followed, none past its history, none for a stock it does not follow', async () => {
    const { gateway } = await open();
    expect((await gateway.bars('AIR', '1D')).map((b) => b.close)).toEqual([150.5, 152.4]);
    expect(await gateway.bars('AIR', '1D', Date.UTC(2020, 0, 1))).toEqual([]);
    expect(await gateway.bars('MC', '1D')).toEqual([]);
  });

  it('finds stocks and indices by name, a stock by its ISIN once per listing, and nothing for an ISIN IBKR does not know', async () => {
    const { gateway, ib } = await open();
    ib.matches = [
      { contract: { symbol: 'AIR', secType: SecType.STK, currency: 'EUR', primaryExch: 'SBF', description: 'AIRBUS SE' } },
      // IBKR names an index's exchange as a stock's primary one (20 Nov. 2026: SPX, NDX and DAX came with no exchange).
      { contract: { symbol: 'SX5E', secType: SecType.IND, currency: 'EUR', primaryExch: 'EUREX', description: 'Euro Stoxx 50' } },
      { contract: { symbol: 'AIRX', secType: SecType.STK, currency: 'GBP', primaryExch: 'LSE' } },
    ];
    expect(await gateway.searchSymbols('air')).toEqual([
      { symbol: 'SX5E.IND', name: 'Euro Stoxx 50 (index)', currency: 'EUR', exchange: 'EUREX' },
      { symbol: 'AIR', name: 'AIRBUS SE', currency: 'EUR', exchange: 'SBF' },
      // In pounds: traded, under its currency, as any listing outside the euro, the dollar and the Hong Kong dollar.
      { symbol: 'AIRX.GBP', name: 'AIRX', currency: 'GBP', exchange: 'LSE' },
    ]);
    expect(await gateway.searchSymbols('nl0000235190')).toEqual([{ symbol: 'AIR', name: 'AIRBUS SE', currency: 'EUR', exchange: 'SBF' }]);
    expect(await gateway.searchSymbols('US0000000000')).toEqual([]);

    // A code found only in a currency the desk does not trade: its home listing, charted only under its currency, then
    // the company's listings in the ones it trades by its name; none of IBKR's listings that do not trade.
    ib.searched = [];
    ib.matches = [{ contract: { symbol: 'D05', secType: SecType.STK, currency: 'SGD', primaryExch: 'SGX', description: 'DBS GROUP HOLDINGS LTD' } }];
    const byName = [
      { contract: { symbol: 'DBSDY', secType: SecType.STK, currency: 'USD', primaryExch: 'PINK', description: 'DBS GROUP HOLDINGS LTD-ADR' } },
      { contract: { symbol: 'DEV', secType: SecType.STK, currency: 'EUR', primaryExch: 'FWB', description: 'DBS GROUP HOLDINGS LTD' } },
      { contract: { symbol: 'DBS.TEN', secType: SecType.STK, currency: 'USD', primaryExch: 'CORPACT', description: 'DBS GROUP HOLDINGS LTD - TENDER' } },
    ];
    const lookup = ib.getMatchingSymbols;
    ib.getMatchingSymbols = async (query: string) => (query === 'DBS GROUP HOLDINGS LTD' ? (ib.searched.push(query), byName) : lookup(query));
    expect((await gateway.searchSymbols('D05')).map((m) => `${m.symbol} ${m.exchange}`)).toEqual(['D05.SGD SGX', 'DBSDY PINK', 'DEV FWB']);
    expect(ib.searched).toEqual(['D05', 'DBS GROUP HOLDINGS LTD']);
    // The yen is traded: 7203 is Toyota itself, under its currency, London's dotted tickers too; no other listing
    // looked for.
    ib.searched = [];
    ib.matches = [
      { contract: { symbol: '7203', secType: SecType.STK, currency: 'JPY', primaryExch: 'TSEJ', description: 'TOYOTA MOTOR CORP' } },
      { contract: { symbol: 'BP.', secType: SecType.STK, currency: 'GBP', primaryExch: 'LSE', description: 'BP PLC' } },
      { contract: { symbol: 'X/Y', secType: SecType.STK, currency: 'CHF', primaryExch: 'EBS', description: 'NOT READ BACK' } },
    ];
    expect((await gateway.searchSymbols('7203')).map((m) => `${m.symbol} ${m.exchange}`)).toEqual(['7203.JPY TSEJ', 'BP..GBP LSE']);
    expect(ib.searched).toEqual(['7203']);
    // Hong Kong's dollar is traded: 1810 is Xiaomi itself, no other listing looked for.
    ib.searched = [];
    ib.matches = [{ contract: { symbol: '1810', secType: SecType.STK, currency: 'HKD', primaryExch: 'SEHK', description: 'XIAOMI CORP-CLASS B' } }];
    expect((await gateway.searchSymbols('1810')).map((m) => `${m.symbol} ${m.exchange}`)).toEqual(['1810 SEHK']);
    expect(ib.searched).toEqual(['1810']);
    ib.getMatchingSymbols = lookup;
  });

  it('finds a cryptocurrency and a metal, follows them on their own venues, charted round the clock, a metal priced at the middle of bid and ask', async () => {
    const { gateway, ib } = await open();
    ib.matches = [
      { contract: { symbol: 'BTC', secType: SecType.CRYPTO, currency: 'USD', primaryExch: 'ZEROHASHE', description: 'Bitcoin cryptocurrency' } },
      { contract: { symbol: 'XAUUSD', secType: SecType.CMDTY, currency: 'USD', primaryExch: 'IBCMDTY', description: 'London Gold' } },
      // A commodity that is no precious metal: left out.
      { contract: { symbol: 'NGAS', secType: SecType.CMDTY, currency: 'USD', primaryExch: 'IBCMDTY' } },
    ];
    expect(await gateway.searchSymbols('btc')).toEqual([
      { symbol: 'BTC.USD', name: 'Bitcoin cryptocurrency', currency: 'USD', exchange: 'ZEROHASHE' },
      { symbol: 'XAUUSD', name: 'London Gold', currency: 'USD', exchange: 'IBCMDTY' },
    ]);
    // A metal by its name: its IBKR code searched too, what both find given once.
    ib.searched = [];
    expect((await gateway.searchSymbols('Gold')).map((m) => m.symbol)).toEqual(['BTC.USD', 'XAUUSD']);
    expect(ib.searched).toEqual(['Gold', 'XAU']);

    await gateway.follow({ symbol: 'BTC.USD', currency: 'USD', primaryExchange: 'ZEROHASHE' });
    await gateway.follow({ symbol: 'XAUUSD', currency: 'USD', primaryExchange: 'IBCMDTY' });
    expect(gateway.instruments()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ symbol: 'BTC.USD', name: 'Bitcoin cryptocurrency', currency: 'USD', exchange: 'ZEROHASHE' }),
        expect.objectContaining({ symbol: 'XAUUSD', name: 'London Gold', currency: 'USD', exchange: 'IBCMDTY' }),
      ]),
    );
    ib.history = [];
    expect(await gateway.bars('BTC.USD', '1h')).toHaveLength(2);
    expect(await gateway.bars('XAUUSD', '1h')).toHaveLength(2);
    // Bitcoin on Zero Hash's European venue, its aggregated trades; gold, the middle of its bid and ask; both at every
    // hour.
    expect(ib.history).toEqual([
      { conId: BTC_EU.contract.conId, what: 'AGGTRADES', useRth: 0 },
      { conId: GOLD.contract.conId, what: 'MIDPOINT', useRth: 0 },
    ]);
    const quotes: unknown[] = [];
    gateway.onQuote((q) => quotes.push(q));
    ib.quotesOf(GOLD.contract.conId!).next(ticks([[1, 3880], [2, 3882], [9, 3870]]));
    expect(quotes.at(-1)).toEqual({ symbol: 'XAUUSD', last: 3881, previousClose: 3870, session: 'regular' });
  });

  it('places a bracket as three legs, the entry held until the stop transmits, and never twice for one key', async () => {
    const { gateway, ib } = await open();
    const order = { ref: 'ref-1', symbol: 'AIR', side: 'LONG' as const, orderType: 'LMT' as const, entry: 152, stop: 149, target: 160, qty: 40 };
    const placed = await gateway.placeBracket(order);
    expect(ib.placed.map(({ id, order: o }) => [id - ib.placed[0]!.id, o.orderType, o.action, o.transmit, o.parentId ?? 0, o.orderRef])).toEqual([
      [0, 'LMT', 'BUY', false, 0, 'ref-1'],
      [1, 'LMT', 'SELL', false, ib.placed[0]!.id, 'ref-1'],
      [2, 'STP', 'SELL', true, ib.placed[0]!.id, 'ref-1'],
    ]);
    expect(ib.placed[0]!.id).toBeGreaterThanOrEqual(10_000_000);
    expect(placed).toEqual({ brokerOrderId: String(ib.placed[0]!.id) });
    expect(await gateway.placeBracket(order)).toEqual(placed);
    expect(ib.placed).toHaveLength(3);
    await gateway.syncOrders();
    expect(gateway.account().orders.map((o) => o.role).sort()).toEqual(['entry', 'stop', 'target']);
  });

  it('marks for outside regular hours a limit and a stop limit only, never a market order nor a plain stop', async () => {
    const { gateway, ib } = await open();
    const sent = () => ib.placed.map(({ order: o }) => [o.orderType, o.outsideRth ?? false]);
    await gateway.placeBracket({ ref: 'rth-1', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40, outsideRth: true });
    expect(sent()).toEqual([['LMT', true], ['LMT', true], ['STP', false]]);
    ib.placed.length = 0;
    await gateway.placeBracket({ ref: 'rth-2', symbol: 'AIR', side: 'LONG', orderType: 'MKT', entry: 152, stop: 149, target: 160, qty: 40, outsideRth: true });
    expect(sent()).toEqual([['MKT', false], ['LMT', true], ['STP', false]]);
    ib.placed.length = 0;
    await gateway.placeSingle({ symbol: 'AIR', action: 'SELL', orderType: 'LMT', price: 160, qty: 10, ref: 'rth-3', outsideRth: true, stop: 149, target: 165 });
    expect(sent().toSorted()).toEqual([['LMT', true], ['LMT', true], ['STP', false]]);
    ib.placed.length = 0;
    await gateway.placeSingle({ symbol: 'AIR', action: 'SELL', orderType: 'STP', price: 149, qty: 10, ref: 'rth-4', outsideRth: true });
    expect(sent()).toEqual([['STP', false]]);
    ib.placed.length = 0;
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 10, stop: 149, target: 165, ref: 'rth-5', outsideRth: true });
    expect(sent()).toEqual([['LMT', true], ['STP', false]]);
  });

  it('sends an entry for the day or until cancelled as asked, its stop and target until cancelled whatever it is', async () => {
    const { gateway, ib } = await open();
    const tifs = () => ib.placed.map(({ order: o }) => [o.orderType, o.tif]);
    const bracket = { symbol: 'AIR', side: 'LONG' as const, orderType: 'LMT' as const, entry: 152, stop: 149, target: 160, qty: 40 };
    // As before when none is asked: a bracket's entry for the day, an order alone until cancelled, at the market for the day.
    await gateway.placeBracket({ ...bracket, ref: 'tif-1' });
    await gateway.placeBracket({ ...bracket, ref: 'tif-2', tif: 'GTC' });
    expect(tifs()).toEqual([['LMT', 'DAY'], ['LMT', 'GTC'], ['STP', 'GTC'], ['LMT', 'GTC'], ['LMT', 'GTC'], ['STP', 'GTC']]);
    ib.placed.length = 0;
    await gateway.placeSingle({ symbol: 'AIR', action: 'BUY', orderType: 'LMT', price: 150, qty: 10, ref: 'tif-3' });
    await gateway.placeSingle({ symbol: 'AIR', action: 'BUY', orderType: 'LMT', price: 150, qty: 10, ref: 'tif-4', tif: 'DAY', stop: 145 });
    await gateway.placeSingle({ symbol: 'AIR', action: 'BUY', orderType: 'MKT', price: null, qty: 10, ref: 'tif-5' });
    expect(tifs()).toEqual([['LMT', 'GTC'], ['LMT', 'DAY'], ['STP', 'GTC'], ['MKT', 'DAY']]);
  });

  it('places a trailing stop as IBKR’s TRAIL from its stop price, by an amount or a percent, reads it back at the level IBKR moved it to, and moves or resizes it trailing', async () => {
    const { gateway, ib } = await open();
    ib.hold(10);
    await gateway.placeBracket({ ref: 'trail-1', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40, trail: { unit: 'amount', value: 3 } });
    expect(ib.placed.map(({ order: o }) => o.orderType)).toEqual(['LMT', 'LMT', 'TRAIL']);
    expect(ib.placed[2]!.order).toMatchObject({ trailStopPrice: 149, auxPrice: 3, tif: 'GTC', transmit: true });
    expect(ib.placed[2]!.order.trailingPercent).toBeUndefined();
    ib.placed.length = 0;
    await gateway.placeSingle({ symbol: 'AIR', action: 'SELL', orderType: 'STP', price: 149, qty: 10, ref: 'trail-2', trail: { unit: 'percent', value: 2 } });
    expect(ib.placed[0]!.order).toMatchObject({ orderType: 'TRAIL', trailStopPrice: 149, trailingPercent: 2, tif: 'GTC' });
    expect(ib.placed[0]!.order.auxPrice).toBeUndefined();
    // The price up, IBKR raises it: listed at its level now, a stop that trails.
    ib.open.find((o) => o.order.orderRef === 'trail-2')!.order.trailStopPrice = 151.5;
    await gateway.syncOrders();
    const stop = gateway.account().orders.find((o) => o.price === 151.5)!;
    expect(stop).toMatchObject({ role: 'stop', orderType: 'STP', trail: { unit: 'percent', value: 2 }, tif: 'GTC' });
    expect(gateway.account().orders.find((o) => o.price === 149)).toMatchObject({ trail: { unit: 'amount', value: 3 } });
    // Moved, it starts again from there; resized, it keeps trailing.
    await gateway.changeOrderPrice(stop.id, 152);
    expect(ib.placed.at(-1)!.order).toMatchObject({ orderType: 'TRAIL', trailStopPrice: 152, trailingPercent: 2 });
    await gateway.changeOrderQty(stop.id, 5);
    expect(ib.placed.at(-1)!.order).toMatchObject({ orderType: 'TRAIL', trailStopPrice: 152, trailingPercent: 2, totalQuantity: 5 });
    // Paired with a target, the stop still trails.
    ib.placed.length = 0;
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 5, stop: 149, target: 165, ref: 'trail-3', trail: { unit: 'amount', value: 2 } });
    expect(ib.placed.map(({ order: o }) => [o.orderType, o.trailStopPrice ?? null, o.auxPrice ?? null])).toEqual([['LMT', null, null], ['TRAIL', 149, 2]]);
  });

  it('places a stop limit as IBKR’s STP LMT, alone and as the stop of a pair, reads it back as one, and moves its limit with its stop', async () => {
    const { gateway, ib } = await open();
    await gateway.placeSingle({ symbol: 'AIR', action: 'SELL', orderType: 'STPLMT', price: 149, limitPrice: 148.5, qty: 10, ref: 'sl-1', outsideRth: true });
    expect(ib.placed.map(({ order: o }) => [o.orderType, o.auxPrice, o.lmtPrice, o.outsideRth])).toEqual([['STP LMT', 149, 148.5, true]]);
    await gateway.syncOrders();
    expect(gateway.account().orders.map((o) => [o.orderType, o.price])).toEqual([['STPLMT', 149]]);
    // Its stop dragged a point lower: the limit keeps its distance.
    const id = gateway.account().orders[0]!.id;
    await gateway.changeOrderPrice(id, 148);
    expect(ib.placed.at(-1)!.order).toMatchObject({ orderType: 'STP LMT', auxPrice: 148, lmtPrice: 147.5 });
    ib.placed.length = 0;
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 10, stop: 149, stopLimit: 148.2, target: 165, ref: 'sl-2' });
    expect(ib.placed.map(({ order: o }) => [o.orderType, o.auxPrice ?? null, o.lmtPrice ?? null])).toEqual([['LMT', null, 165], ['STP LMT', 149, 148.2]]);
  });

  it('says IBKR refused an order, and refuses one on a stock it does not follow', async () => {
    const { gateway, ib } = await open();
    ib.refuse = true;
    await expect(gateway.placeBracket({ ref: 'ref-2', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 })).rejects.toBeInstanceOf(OrderRefused);
    await expect(gateway.placeSingle({ ref: 'ref-3', symbol: 'MC', action: 'BUY', orderType: 'MKT', price: null, qty: 1 } as never)).rejects.toThrow('Stock not followed');
  });

  it("moves an order's price and quantity, and cancels it", async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeBracket({ ref: 'ref-4', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    const stop = gateway.account().orders.find((o) => o.role === 'stop')!;
    await gateway.changeOrderPrice(stop.id, 148.5);
    expect(ib.placed.at(-1)!.order).toMatchObject({ orderType: 'STP', auxPrice: 148.5, transmit: true });
    await gateway.changeOrderQty(stop.id, 20);
    expect(ib.placed.at(-1)!.order).toMatchObject({ totalQuantity: 20 });

    await gateway.cancelOrder(stop.id);
    await gateway.syncOrders();
    expect(gateway.account().orders.some((o) => o.id === stop.id)).toBe(false);
    await expect(gateway.cancelOrder('nope')).rejects.toThrow('Order not found');
  });

  it('acknowledges an order at the market by its fills, within a second', async () => {
    const { gateway, ib } = await open();
    const started = Date.now();
    await gateway.placeSingle({ symbol: 'AIR', action: 'BUY', orderType: 'MKT', price: null, qty: 10, ref: 'mkt-1' });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(ib.placed.at(-1)!.order).toMatchObject({ orderType: 'MKT', totalQuantity: 10 });
    expect(ib.open.some((o) => o.order.orderRef === 'mkt-1')).toBe(false);
  });

  it('refuses a change at once when IBKR rejects it, the order standing as it was', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeBracket({ ref: 'ref-c', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    const stop = gateway.account().orders.find((o) => o.role === 'stop')!;
    ib.refuseChange = true;
    const started = Date.now();
    await expect(gateway.changeOrderPrice(stop.id, 148.5)).rejects.toThrow(/refused by the broker/);
    expect(Date.now() - started).toBeLessThan(2_000);
    await gateway.syncOrders();
    expect(gateway.account().orders.find((o) => o.role === 'stop')!.price).toBe(149);
  });

  it('takes the legs IBKR took down when it refuses one leg of a bracket, and says nothing was placed', async () => {
    const { gateway, ib } = await open();
    ib.hold(0);
    ib.refuseStop = true;
    await expect(gateway.placeBracket({ ref: 'ref-h', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 })).rejects.toThrow(/refused by the broker/);
    const parentId = ib.placed.find((p) => p.order.orderRef === 'ref-h' && !p.order.parentId)!.id;
    expect(ib.log.filter((e) => e.startsWith('cancel:'))).toEqual(expect.arrayContaining([`cancel:${parentId}`, `cancel:${parentId + 1}`]));
  });

  it('closes what is left when the stop fills during its cancel, and sells nothing when nothing is left', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeBracket({ ref: 'ref-f', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    const stopId = ib.placed.find((p) => p.order.orderRef === 'ref-f' && p.order.orderType === 'STP')!.id;
    // The stop fills in part as its cancel arrives: the close sells the 25 left, not 40.
    ib.fillOnCancel.set(stopId, 15);
    await gateway.closePosition('AIR');
    expect(ib.placed.find((p) => p.order.orderRef === 'close-AIR')!.order).toMatchObject({ totalQuantity: 25 });
    // The stop fills whole as its cancel arrives: nothing left to sell, no close goes.
    ib.hold(40);
    await gateway.placeBracket({ ref: 'ref-g', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    const secondStop = ib.placed.find((p) => p.order.orderRef === 'ref-g' && p.order.orderType === 'STP')!.id;
    ib.fillOnCancel.set(secondStop, 40);
    const closes = ib.placed.filter((p) => p.order.orderRef === 'close-AIR').length;
    await expect(gateway.closePosition('AIR')).rejects.toThrow(/.* was already closed by its stop: nothing to sell\./);
    expect(ib.placed.filter((p) => p.order.orderRef === 'close-AIR')).toHaveLength(closes);
  });

  it("tells of a target IBKR cancelled on its own after the desk cancelled the stop beside it", async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeBracket({ ref: 'ref-n', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    const stop = gateway.account().orders.find((o) => o.role === 'stop')!;
    await gateway.cancelOrder(stop.id);
    // IBKR's own doing, a moment later: the target cancelled with the position still open.
    ib.open = ib.open.map((o) => (o.order.orderType === 'LMT' && o.order.parentId ? ({ ...o, orderState: { status: 'Cancelled' } } as OpenOrder) : o));
    await gateway.syncOrders();
    expect(gateway.account().notices?.map((n) => n.message)).toEqual([expect.stringMatching(/IBKR cancelled the target of AIR/)]);
  });

  it('places a stop and a target on shares held as one OCA group that reduces the other on a fill, with no parent', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 40, stop: 149, target: 160, ref: 'pair-1' });
    const [target, stop] = ib.placed.slice(-2);
    expect(target!.order).toMatchObject({ action: 'SELL', orderType: 'LMT', lmtPrice: 160, totalQuantity: 40, ocaGroup: 'oca-pair-1', ocaType: 2, transmit: true });
    expect(stop!.order).toMatchObject({ action: 'SELL', orderType: 'STP', auxPrice: 149, totalQuantity: 40, ocaGroup: 'oca-pair-1', ocaType: 2, transmit: true });
    expect(target!.order.parentId).toBeUndefined();
    await gateway.syncOrders();
    expect(gateway.account().orders.map((o) => o.role).sort()).toEqual(['stop', 'target']);
  });

  it('cancels the stop and the target, then closes the position at the market', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeBracket({ ref: 'ref-5', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    await gateway.closePosition('AIR');
    const close = ib.placed.find((p) => p.order.orderRef === 'close-AIR')!;
    expect(close.order).toMatchObject({ orderType: 'MKT', action: 'SELL', totalQuantity: 40 });
    // IBKR counts the working stop and target with the close as shares to sell: cancelled first, the close is the held shares alone.
    const cancels = ib.log.flatMap((e, i) => (e.startsWith('cancel:') ? [i] : []));
    expect(cancels.length).toBeGreaterThan(0);
    expect(ib.log.indexOf('place:close-AIR')).toBeGreaterThan(Math.max(...cancels));
    await gateway.syncOrders();
    expect(gateway.account().orders).toEqual([]);
    await expect(gateway.closePosition('AIR')).rejects.toThrow('No AIR position');
  });

  it('closes the position when cancelling its target already took its stop', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    ib.cancelTakesSibling = true;
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 40, stop: 149, target: 160, ref: 'pair-2' });
    await gateway.syncOrders();
    await gateway.closePosition('AIR');
    expect(ib.placed.find((p) => p.order.orderRef === 'close-AIR')!.order).toMatchObject({ orderType: 'MKT', action: 'SELL', totalQuantity: 40 });
  });

  it('sells nothing when a leg cannot be cancelled before the close, and says it stands', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 40, stop: 149, target: 160, ref: 'pair-3' });
    await gateway.syncOrders();
    ib.refuseCancel = true;
    await expect(gateway.closePosition('AIR')).rejects.toThrow(/The target on AIR could not be cancelled before closing .* nothing was sold/);
    expect(ib.placed.some((p) => p.order.orderRef === 'close-AIR')).toBe(false);
    expect(gateway.account().orders.map((o) => o.role).sort()).toEqual(['stop', 'target']);
  });

  it('warns that the position lost its stop when IBKR refuses the close after the legs were cancelled', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 40, stop: 149, target: 160, ref: 'pair-4' });
    await gateway.syncOrders();
    ib.refuse = true;
    await expect(gateway.closePosition('AIR')).rejects.toBeInstanceOf(OrderRefused);
    expect(gateway.account().notices?.map((n) => n.message)).toEqual([expect.stringMatching(/Closing AIR was refused .* unprotected, place a new stop/)]);
    // No position left: nothing to close, nothing sent.
    ib.hold(0);
    await expect(gateway.closePosition('AIR')).rejects.toThrow('No AIR position');
    await expect(gateway.closePosition('MC')).rejects.toThrow('Stock not followed');
  });

  it('finds a bracket sent before a restart, warns when a leg of it was refused, and one already filled', async () => {
    const { gateway: before, ib } = await open();
    const placed = await before.placeBracket({ ref: 'ref-restart', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    ib.open = ib.open.map((o) => (o.order.orderType === 'STP' ? ({ ...o, orderState: { status: 'Inactive' } } as OpenOrder) : o));
    ib.executions = [{ contract: AIR, execution: { orderId: 77, orderRef: 'ref-filled' } }];
    const { gateway } = await open(ib);
    expect(await gateway.placedUnder('ref-restart')).toEqual(placed);
    expect(gateway.account().notices?.map((n) => n.message)).toEqual([expect.stringMatching(/IBKR refused part of order .* \(Inactive\): check that its stop is in place/)]);
    expect(await gateway.placedUnder('ref-filled')).toEqual({ brokerOrderId: '77' });
    expect(await gateway.placedUnder('ref-unknown')).toBeNull();
    // Every leg dead: no placed order, a resend places it again.
    ib.open = ib.open.map((o) => ({ ...o, orderState: { status: 'Inactive' } }) as OpenOrder);
    expect(await gateway.placedUnder('ref-restart')).toBeNull();
  });

  it('cuts the stop and the target down to the shares held once an entry filled in part has expired, a minute later', async () => {
    const { gateway, ib } = await open();
    await gateway.placeBracket({ ref: 'ref-part', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    ib.open = ib.open.filter((o) => o.order.parentId);
    ib.hold(15);
    await gateway.syncOrders();
    // At once, IBKR may only be late to tell the position: nothing changes yet.
    expect(gateway.account().orders.map((o) => o.qty)).toEqual([40, 40]);
    laterBy(61_000);
    await gateway.syncOrders();
    await expect.poll(() => ib.open.map((o) => o.order.totalQuantity)).toEqual([15, 15]);
    await expect.poll(() => (gateway.account().notices ?? []).map((n) => n.message).sort()).toEqual([
      expect.stringMatching(/^Stop on AIR reduced to 15 shares/),
      expect.stringMatching(/^Target on AIR reduced to 15 shares/),
    ]);
  });

  it('tells once of an exit left without a position', async () => {
    const { gateway, ib } = await open();
    ib.hold(40);
    await gateway.placeExitPair({ symbol: 'AIR', action: 'SELL', qty: 40, stop: 149, target: 160, ref: 'pair-5' });
    ib.hold(0);
    await gateway.syncOrders();
    laterBy(61_000);
    await gateway.syncOrders();
    const said = [expect.stringMatching(/^The stop on AIR has no position left to cover/), expect.stringMatching(/^The target on AIR has no position left to cover/)];
    expect(gateway.account().notices?.map((n) => n.message).sort()).toEqual(said);
    await gateway.syncOrders();
    expect(gateway.account().notices).toHaveLength(2);
  });

  it('tells of stops that together cover more than the position, changing none of them', async () => {
    const { gateway, ib } = await open();
    ib.hold(30);
    for (const [ref, price, qty] of [['alone-1', 149, 33], ['alone-2', 148, 35]] as const) await gateway.placeSingle({ symbol: 'AIR', action: 'SELL', orderType: 'STP', price, qty, ref });
    await gateway.syncOrders();
    const sent = ib.placed.length;
    laterBy(61_000);
    await gateway.syncOrders();
    expect(gateway.account().notices?.[0]!.message).toMatch(/The stops of AIR cover more than the 30 shares held/);
    expect(ib.placed).toHaveLength(sent);
  });

  it('follows on its own a stock held that no list names, to price it', async () => {
    const { gateway, ib } = await open();
    expect(gateway.instruments().map((i) => i.symbol)).toEqual(['AIR']);
    ib.hold(1000, VOD);
    await expect.poll(() => gateway.instruments().map((i) => i.symbol)).toEqual(['AIR', 'VOD.GBP']);
    await expect.poll(() => gateway.account().positions).toEqual([expect.objectContaining({ symbol: 'VOD.GBP', qty: 1000 })]);
  });

  it('charts a continuous future on the standard contract of each exchange, not its mini, and serves no page before its first', async () => {
    const { gateway, ib } = await open();
    const dax = (conId: number, exchange: string, multiplier: number, longName: string) =>
      ({ ...AIR_DETAILS, contract: { conId, symbol: 'DAX', secType: SecType.CONTFUT, currency: 'EUR', exchange, multiplier, tradingClass: `F${multiplier}` }, longName, validExchanges: exchange }) as unknown as ContractDetails;
    ib.futures = [dax(1, 'QBALGO', 25, 'algo'), dax(2, 'EUREX', 5, 'Mini-DAX'), dax(3, 'EUREX', 25, 'DAX Index')];
    const found = (await gateway.searchSymbols('DAX')).filter((m) => m.exchange === 'EUREX');
    expect(found).toHaveLength(1);
    const { symbol, currency, exchange } = found[0]!;
    const future = await gateway.follow({ symbol, currency, primaryExchange: exchange });
    expect(future).toMatchObject({ symbol, exchange: 'EUREX' });
    expect((await gateway.bars(symbol, '1D')).map((b) => b.close)).toEqual([150.5, 152.4]);
    // Round the clock, whatever the chart asks; and no request at all for bars before its one page.
    expect(ib.history.at(-1)).toMatchObject({ useRth: 0 });
    const asked = ib.history.length;
    expect(await gateway.bars(symbol, '1D', Date.UTC(2026, 0, 1))).toEqual([]);
    expect(ib.history).toHaveLength(asked);
  });

  it('passes the live bars of a stock to its chart until it leaves, and none for a stock it does not follow', async () => {
    const { gateway, ib } = await open();
    const closes: number[] = [];
    const stop = gateway.onBar('AIR', '1D', (b) => closes.push(b.close));
    ib.live.next(bar(16, 153));
    ib.live.next(bar(16, 154));
    expect(closes).toEqual([153, 154]);
    stop();
    ib.live.next(bar(16, 155));
    expect(closes).toEqual([153, 154]);
    const none = gateway.onBar('MC', '1D', () => closes.push(0));
    ib.live.next(bar(16, 156));
    none();
    expect(closes).toEqual([153, 154]);
  });

  it("gives a stock's market context once a quarter of an hour, none for what is no stock", async () => {
    const { gateway, ib } = await open();
    expect(await gateway.marketContext('MC', null)).toBeNull();
    const first = gateway.marketContext('AIR', null);
    expect(gateway.marketContext('AIR', null)).toBe(first);
    expect(await first).toMatchObject({ symbol: 'AIR', shortable: { level: 'easy', shares: 5000 } });
    const asked = ib.history.length;
    await gateway.marketContext('AIR', null);
    expect(ib.history).toHaveLength(asked);
    laterBy(16 * 60_000);
    await gateway.marketContext('AIR', null);
    expect(ib.history.length).toBeGreaterThan(asked);
  });

  it('reads the fills with their commission in the base currency', async () => {
    const { gateway, ib } = await open();
    ib.executions = [{ contract: AIR, execution: { execId: 'x1', permId: 7, orderRef: 'ref-1', side: 'BOT', shares: 40, price: 152, time: '20261113-09:30:00', orderId: 1 } }];
    expect(await gateway.executions()).toEqual([
      expect.objectContaining({ execId: 'x1', permId: 7, orderRef: 'ref-1', symbol: 'AIR', side: 'BUY', qty: 40, price: 152, fxToBase: 1, commission: 1.25, executedAt: Date.UTC(2026, 10, 13, 9, 30) }),
    ]);
  });

  it('tells what IBKR did on its own to an order of the desk: one refused afterwards', async () => {
    const { gateway, ib } = await open();
    await gateway.placeBracket({ ref: 'ref-6', symbol: 'AIR', side: 'LONG', orderType: 'LMT', entry: 152, stop: 149, target: 160, qty: 40 });
    await gateway.syncOrders();
    ib.open = ib.open.map((o, i) => (i === 0 ? ({ ...o, orderState: { status: 'Inactive' } } as OpenOrder) : o));
    await gateway.syncOrders();
    expect((gateway.account().notices ?? []).map((n) => n.message)).toEqual([expect.stringMatching(/IBKR refused the entry of AIR/)]);
  });

  it('closes for good: disconnected, positions unknown, and every request refused', async () => {
    const { gateway, ib } = await open();
    gateway.close();
    expect(ib.disconnected).toBe(true);
    expect(gateway.account()).toMatchObject({ connected: false, positionsKnown: false });
    await expect(gateway.searchSymbols('AIR')).rejects.toThrow();
  });
});
