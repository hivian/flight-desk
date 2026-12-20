import { describe, expect, it } from 'vitest';
import type { BrokerAccount } from '../../../shared/schemas.ts';
import { createQuoteInterest } from './quote-interest.ts';

describe('createQuoteInterest', () => {
  it('quotes the stocks held, with an order or an alert waiting, and what the open pages show, nothing else', () => {
    let account = { positions: [{ symbol: 'AIR' }], orders: [{ symbol: 'TTE' }] } as unknown as BrokerAccount;
    let onAccount = () => {};
    const told: string[][] = [];
    const lists: Record<string, string[]> = { semis: ['NVDA', 'AVGO'], health: ['LLY'] };
    const alerts = ['SAN'];
    const interest = createQuoteInterest(
      {
        account: () => account,
        onAccount: (listener) => ((onAccount = () => listener(account)), () => {}),
        quoteOnly: (symbols) => told.push([...symbols].sort()),
      },
      { alerted: () => alerts, listed: (id) => lists[id] ?? [] },
    );
    expect(told.at(-1)).toEqual(['AIR', 'SAN', 'TTE']);

    const close = interest.open({ chart: 'MSFT', list: 'semis' });
    expect(told.at(-1)).toEqual(['AIR', 'AVGO', 'MSFT', 'NVDA', 'SAN', 'TTE']);
    // A stock added to the list open.
    lists.semis!.push('KLAC');
    interest.changed();
    expect(told.at(-1)).toContain('KLAC');
    // A position closed: its quote goes, unless something else shows it.
    account = { positions: [], orders: [{ symbol: 'TTE' }] } as unknown as BrokerAccount;
    onAccount();
    expect(told.at(-1)).toEqual(['AVGO', 'KLAC', 'MSFT', 'NVDA', 'SAN', 'TTE']);
    // The same account again changes nothing at the broker.
    const count = told.length;
    onAccount();
    expect(told).toHaveLength(count);

    close();
    expect(told.at(-1)).toEqual(['SAN', 'TTE']);
  });

  it('tells them in the order of interest: the chart, the positions, the working orders, then the alerts and the list', () => {
    const account = { positions: [{ symbol: 'AIR' }], orders: [{ symbol: 'TTE' }, { symbol: 'AIR' }] } as unknown as BrokerAccount;
    const told: string[][] = [];
    const interest = createQuoteInterest(
      { account: () => account, onAccount: () => () => {}, quoteOnly: (symbols) => told.push([...symbols]) },
      { alerted: () => ['SAN'], listed: () => ['NVDA', 'AIR', 'AVGO'] },
    );
    interest.open({ chart: 'MSFT', list: 'semis' });
    expect(told.at(-1)).toEqual(['MSFT', 'AIR', 'TTE', 'SAN', 'NVDA', 'AVGO']);
  });
});
