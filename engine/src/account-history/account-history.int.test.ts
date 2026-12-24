import { afterEach, describe, expect, it, vi } from 'vitest';
import { deskTime } from '../../../shared/time.ts';
import { openDatabase } from '../db/database.ts';
import { createAccountHistory, type FetchText } from './account-history.ts';

const TOKEN = '123456789012345678901234';
const SENT = '<FlexStatementResponse><Status>Success</Status><ReferenceCode>42</ReferenceCode></FlexStatementResponse>';
const PENDING = '<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>in progress</ErrorMessage></FlexStatementResponse>';
const day = (date: string, total: number) => `<EquitySummaryByReportDateInBase currency="EUR" reportDate="${date}" total="${total}" />`;
const statement = (...rows: string[]) => `<FlexQueryResponse><FlexStatements><FlexStatement>${rows.join('')}</FlexStatement></FlexStatements></FlexQueryResponse>`;

// Answers each request with the next text, and keeps the addresses asked for.
function scripted(...answers: string[]) {
  const asked: string[] = [];
  const get: FetchText = async (url) => {
    asked.push(url);
    const answer = answers.shift();
    if (answer === undefined) throw new Error('IBKR’s Flex service unreachable.');
    return answer;
  };
  return { get, asked };
}

const history = (get: FetchText) => createAccountHistory(openDatabase(':memory:'), () => 1_000, { get, wait: async () => undefined });

describe('account history', () => {
  it('does nothing until a query and a token are given, and never hands the token back', async () => {
    const { get, asked } = scripted();
    const store = history(get);
    expect(await store.sync()).toMatchObject({ configured: false });
    store.configure({ queryId: '987654', token: TOKEN });
    expect(JSON.stringify(store.status())).not.toContain(TOKEN);
    expect(asked).toEqual([]);
  });

  it('asks for a statement, waits while IBKR builds it, and keeps its days, a later one rewriting a day', async () => {
    const { get, asked } = scripted(SENT, PENDING, statement(day('20261103', 50_000), day('20261104', 50_100)), SENT, statement(day('20261104', 50_200)));
    const store = history(get);
    store.configure({ queryId: '987654', token: TOKEN });
    expect(await store.sync()).toEqual({ configured: true, queryId: '987654', lastSync: 1_000, error: null, since: '2026-11-03' });
    expect(asked[0]).toContain('/SendRequest?t=123456789012345678901234&q=987654&v=3');
    expect(asked[1]).toContain('/GetStatement?t=123456789012345678901234&q=42&v=3');
    await store.sync();
    expect(store.days()).toEqual([
      { day: '2026-11-03', nav: 50_000, flows: 0, other: 0 },
      { day: '2026-11-04', nav: 50_200, flows: 0, other: 0 },
    ]);
  });

  it('goes back a year at a time before the first day kept, by dates, until a statement holds no day', async () => {
    const { get, asked } = scripted(
      SENT,
      statement(day('20261103', 50_000)),
      SENT,
      statement(day('20260105', 40_000), day('20261102', 49_000)),
      SENT,
      statement(day('20251105', 30_000)),
      SENT,
      statement('<EquitySummaryInBase />'),
    );
    const store = history(get);
    store.configure({ queryId: '987654', token: TOKEN });
    await store.sync();
    expect(await store.backfill()).toMatchObject({ error: null, since: '2025-11-05' });
    // The 365 days before the first day kept, then the 365 before those.
    expect(asked[2]).toContain('&v=3&fd=20251103&td=20261102');
    expect(asked[4]).toContain('&v=3&fd=20241103&td=20251102');
    expect(asked[6]).toContain('&v=3&fd=20231104&td=20241102');
    expect(asked).toHaveLength(8);
    expect(store.days().map((d) => d.day)).toEqual(['2025-11-05', '2026-01-05', '2026-11-02', '2026-11-03']);
  });

  it('runs one fetch at a time: a sync asked during a backfill gets its outcome, and asks IBKR for nothing', async () => {
    const { get, asked } = scripted(SENT, statement(day('20261103', 50_000)), SENT, statement('<EquitySummaryInBase />'));
    const store = history(get);
    store.configure({ queryId: '987654', token: TOKEN });
    await store.sync();
    const backfill = store.backfill();
    const sync = store.sync();
    expect(await sync).toEqual(await backfill);
    expect(asked).toHaveLength(4);
    // Free again once done.
    await store.sync();
    expect(asked).toHaveLength(5);
  });

  it("refuses a statement of another account than the one the desk trades, and keeps nothing of it", async () => {
    const other = `<FlexQueryResponse><FlexStatements><FlexStatement accountId="U999">${day('20261103', 9_999)}</FlexStatement></FlexStatements></FlexQueryResponse>`;
    const recorded: unknown[] = [];
    const { get } = scripted(SENT, other);
    const store = createAccountHistory(openDatabase(':memory:'), () => 1_000, { get, wait: async () => undefined, record: (e) => recorded.push(...e), account: () => 'DU111' });
    store.configure({ queryId: '987654', token: TOKEN });
    expect((await store.sync()).error).toMatch(/This Flex report comes from another IBKR account, so the desk reads nothing from it\./);
    expect(store.days()).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('keeps what IBKR answered when it refuses, and keeps the token when only the query changes', async () => {
    const refused = '<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode><ErrorMessage>Token has expired.</ErrorMessage></FlexStatementResponse>';
    const { get, asked } = scripted(refused, SENT, statement(day('20261103', 1)));
    const store = history(get);
    store.configure({ queryId: '987654', token: TOKEN });
    expect((await store.sync()).error).toBe('Your Flex token has expired: generate a new one in the Client Portal.');
    store.configure({ queryId: '111111' });
    expect(await store.sync()).toMatchObject({ error: null, queryId: '111111' });
    expect(asked[1]).toContain(`t=${TOKEN}&q=111111`);
  });
});

describe('account history, when it asks by itself', () => {
  const refusal = (code: number) => `<FlexStatementResponse><Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>No.</ErrorMessage></FlexStatementResponse>`;
  const at = (day: string, hour: number) => deskTime(day, hour);
  // A desk whose clock is moved by hand, its engine started again on the same database.
  function desk(...answers: string[]) {
    const db = openDatabase(':memory:');
    const clock = { now: at('2026-11-04', 9) };
    const { get, asked } = scripted(...answers);
    const start = () => createAccountHistory(db, () => clock.now, { get, wait: async () => undefined });
    const store = start();
    store.configure({ queryId: '987654', token: TOKEN });
    return { store, start, clock, asked };
  }

  it('asks once a day, from the morning on, and again an hour later while the day before is missing', async () => {
    const { store, start, clock } = desk(SENT, statement(day('20261103', 1)), SENT, statement(day('20261103', 1)), SENT, statement(day('20261104', 1)), SENT, statement(day('20261106', 1)));
    expect(store.due()).toBe(true);
    await store.sync();
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-05', 7);
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-05', 8);
    expect(store.due()).toBe(true);
    // The report does not hold the 4th yet.
    await store.sync();
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-05', 9);
    expect(start().due()).toBe(true);
    await store.sync();
    clock.now = at('2026-11-05', 23);
    expect(store.due()).toBe(false);
    // Saturday: Friday's close, then nothing until Tuesday.
    clock.now = at('2026-11-07', 9);
    expect(store.due()).toBe(true);
    await store.sync();
    clock.now = at('2026-11-09', 20);
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-10', 9);
    expect(store.due()).toBe(true);
  });

  it('reads a day again once it is over, when the report was read during it', async () => {
    const { store, clock } = desk(SENT, statement(day('20261104', 1)));
    clock.now = at('2026-11-04', 16);
    await store.sync();
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-05', 9);
    expect(store.due()).toBe(true);
  });

  it('asks nothing more of a token IBKR refuses, through a restart too, until another is given', async () => {
    const { store, start, clock, asked } = desk(refusal(1012));
    await store.sync();
    clock.now = at('2026-12-04', 9);
    expect(store.due()).toBe(false);
    expect(start().due()).toBe(false);
    expect(asked).toHaveLength(1);
    store.configure({ queryId: '987654', token: TOKEN });
    expect(store.status().error).toBeNull();
    expect(store.due()).toBe(true);
  });

  it('tries again an hour after IBKR’s block, and after any other passing failure', async () => {
    const { store, clock } = desk(refusal(1025), refusal(1001));
    expect((await store.sync()).error).toMatch(/IBKR blocks the requests after too many failures\./);
    clock.now = deskTime('2026-11-04', 9, 59);
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-04', 10);
    expect(store.due()).toBe(true);
    expect((await store.sync()).error).toBe('IBKR refuses the Flex query: No.');
    expect(store.due()).toBe(false);
    clock.now = at('2026-11-04', 11);
    expect(store.due()).toBe(true);
  });

  it('is never due without a query', () => {
    expect(history(scripted().get).due()).toBe(false);
  });
});

describe('account history, when IBKR does not deliver', () => {
  afterEach(() => vi.unstubAllGlobals());
  const failed = '<FlexStatementResponse><Status>Fail</Status><ErrorCode>1003</ErrorCode><ErrorMessage>Statement is not available.</ErrorMessage></FlexStatementResponse>';

  it('keeps the refusal of the statement itself, after the request was taken', async () => {
    const store = history(scripted(SENT, failed).get);
    store.configure({ queryId: '987654', token: TOKEN });
    expect((await store.sync()).error).toBe('IBKR refuses the Flex query: Statement is not available.');
  });

  it('gives up after waiting its tries for a statement IBKR keeps preparing', async () => {
    const store = history(scripted(SENT, ...Array(18).fill(PENDING)).get);
    store.configure({ queryId: '987654', token: TOKEN });
    expect((await store.sync()).error).toMatch(/IBKR did not finish the Flex report in time: try again in a few minutes\./);
  });

  it('says once the cash types it does not count, and keeps the days', async () => {
    const log = vi.fn();
    const odd = '<CashTransaction type="Mystery Fee" reportDate="20261103" amount="-5" fxRateToBase="1" />';
    const store = createAccountHistory(openDatabase(':memory:'), () => 1_000, { get: scripted(SENT, statement(day('20261103', 1000), odd)).get, wait: async () => undefined, log });
    store.configure({ queryId: '987654', token: TOKEN });
    await store.sync();
    expect(log).toHaveBeenCalledWith('Flex report: cash movement types ignored, Mystery Fee.');
    expect(store.days()).toHaveLength(1);
  });

  it('reads IBKR over the network by default, and says when it cannot reach it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const store = createAccountHistory(openDatabase(':memory:'), () => 1_000, { wait: async () => undefined });
    store.configure({ queryId: '987654', token: TOKEN });
    expect((await store.sync()).error).toBe('IBKR’s Flex service unreachable.');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(SENT)).mockResolvedValueOnce(new Response(statement(day('20261103', 1000)))));
    expect((await store.sync()).error).toBeNull();
    expect(store.days()).toEqual([{ day: '2026-11-03', nav: 1000, flows: 0, other: 0 }]);
  });
});
