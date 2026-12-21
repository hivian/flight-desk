import { describe, expect, it } from 'vitest';
import { localHostnames, readEngineConfig } from './config.ts';

describe('engine configuration', () => {
  it('takes a DESK_BROKER left in an older .env without refusing it, and says it is no longer read', () => {
    for (const broker of ['ibkr', 'fake']) expect(readEngineConfig({ DESK_BROKER: broker }).leftoverBroker).toBe(true);
    expect(readEngineConfig({ DESK_BROKER: '' }).leftoverBroker).toBe(false);
    expect(readEngineConfig({}).leftoverBroker).toBe(false);
  });

  it("refuses client id 0, IBKR's id for the orders of TWS and the mobile", () => {
    expect(() => readEngineConfig({ IBKR_CLIENT_ID: '0' })).toThrow(/IBKR_CLIENT_ID/);
    expect(readEngineConfig({}).ibkr.clientId).toBe(1);
  });
});

describe('local hostnames', () => {
  it('accepts localhost, the machine’s own addresses, IPv6 in brackets, and the names added', () => {
    const names = localHostnames(['desk.lan']);
    expect(names.has('localhost')).toBe(true);
    expect(names.has('127.0.0.1')).toBe(true);
    expect(names.has('desk.lan')).toBe(true);
    expect([...names].filter((n) => n.includes(':')).every((n) => n.startsWith('['))).toBe(true);
  });
});
