import { describe, expect, it } from 'vitest';
import { localHostnames, readEngineConfig } from './config.ts';

describe('engine configuration', () => {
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
