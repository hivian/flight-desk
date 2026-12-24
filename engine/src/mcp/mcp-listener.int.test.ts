import { createServer, type AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrokerExecution } from '../broker/gateway.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk, type Desk } from '../desk.ts';
import { airbusOrder, SIMULATED_NOW } from '../test-fixtures.ts';
import { canonicalOrder } from '../trading/decision-store.ts';
import { OrderRequest } from '../../../shared/schemas.ts';
import { MCP_PATH, RUN_ENDED_PATH } from '../../../shared/api.ts';
import { setLanguage } from '../../../shared/i18n.ts';
import { createJournalReader } from '../trades/journal-reader.ts';

const HOST = '127.0.0.1';
// A port of its own for each test: the test's fetch keeps a connection to the last port alive, and one reused on a
// listener closed and opened again is reset.
// A free port from the system: a random one could fall in the range it hands out to outgoing connections.
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
let PORT = 0;
beforeEach(async () => {
  PORT = await freePort();
});
const TOKEN = 'a-token-long-enough-for-the-test';
const fill = (execId: string, side: BrokerExecution['side'], price: number, minute: number): BrokerExecution => ({
  execId,
  permId: minute,
  orderRef: null,
  // A stock the IBKR double does not hold: the two fills make the whole trade.
  symbol: 'TTE',
  currency: 'EUR',
  side,
  qty: 10,
  price,
  executedAt: SIMULATED_NOW - (60 - minute) * 60_000,
  fxToBase: 1,
  commission: 1,
});

let desk: Desk;
afterEach(() => desk.mcp.close());

async function connected(): Promise<Client> {
  const client = new Client({ name: 'hermes-test', version: '1.0.0' });
  const url = new URL(`http://${HOST}:${PORT}${MCP_PATH}`);
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  return client;
}

const json = (result: Awaited<ReturnType<Client['callTool']>>) => JSON.parse((result.content as { text: string }[])[0]!.text) as unknown;

describe('MCP listener for Hermes', () => {
  it("tells a client the desk's language at each session, the one to write to the trader in", async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const french = await connected();
    expect(french.getInstructions()).toContain('The desk is in French');
    await french.close();
    setLanguage('en');
    try {
      const english = await connected();
      expect(english.getInstructions()).toContain('The desk is in English');
      await english.close();
    } finally {
      setLanguage('fr');
    }
  });

  it('serves the desk to a token holder, offers no order tool, and takes one verdict per trade', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    // A trade of the desk: its opening fill carries the order's reference, the decision behind it.
    const order = airbusOrder({ symbol: 'TTE' });
    desk.store.insert({ clientOrderId: order.clientOrderId, request: canonicalOrder(OrderRequest.parse(order)), checks: [], mode: 'paper', submittedAt: SIMULATED_NOW });
    desk.executions.record([{ ...fill('open-1', 'BUY', 150, 0), orderRef: order.clientOrderId }, fill('close-1', 'SELL', 156, 30)]);
    desk.hermes.setToken(TOKEN);
    expect(await desk.mcp.apply({ enabled: true, host: HOST, port: PORT })).toMatchObject({ state: 'listening' });

    const refused = await fetch(`http://${HOST}:${PORT}${MCP_PATH}`, { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}' });
    expect(refused.status).toBe(401);

    const client = await connected();
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain('record_review');
    expect(tools).not.toContain('get_exit_lab');
    // The lab is off (LAB_ENABLED): none of its tools, the only ones that place an order, on its own ledger.
    expect(tools.filter((name) => /^lab_|order|cancel|place|halt|limit/.test(name))).toEqual([]);

    const listed = json(await client.callTool({ name: 'list_trades', arguments: { unreviewed_only: true } })) as { baseCurrency: string; trades: { id: string; openedAt: string }[] };
    // SIMULATED_NOW is 15:00 UTC on 2 Nov: the trade opened an hour earlier, 15:00 in Paris.
    expect(listed).toMatchObject({ baseCurrency: 'EUR', trades: [{ id: 'open-1', openedAt: '2026-11-02 15:00' }] });

    // A proposal is not yet a rule: a verdict cannot cite it until the trader adopts it.
    const proposed = json(await client.callTool({ name: 'propose_rule', arguments: { text: 'Stop posé avant d’envoyer', reason: 'Deux trades sans stop la semaine passée.' } })) as { id: string };
    const review = { trade_id: 'open-1', verdict: 'plan_followed', reasons: 'Sortie avant la clôture sous 148, thèse tenue.' };
    expect(await client.callTool({ name: 'record_review', arguments: { ...review, broken_rules: [proposed.id] } })).toMatchObject({ isError: true });
    desk.rules.decide(proposed.id, 'adopted', SIMULATED_NOW);
    expect(json(await client.callTool({ name: 'list_rules', arguments: {} }))).toMatchObject({ rules: [{ id: proposed.id, status: 'adopted' }], setups: expect.arrayContaining([{ id: 'breakout', name: 'Cassure', retired: false }]) });
    expect(json(await client.callTool({ name: 'record_review', arguments: { ...review, broken_rules: [proposed.id] } }))).toMatchObject({ recorded: true });
    expect(desk.trades()[0]!.review?.brokenRules).toEqual([proposed.id]);
    expect(await client.callTool({ name: 'record_review', arguments: { ...review, verdict: 'lucky_win' } })).toMatchObject({ isError: true });
    expect(desk.trades()[0]!.review).toMatchObject({ verdict: 'plan_followed' });
    expect(desk.mcp.status().lastCallAt).toBe(SIMULATED_NOW);
    await client.close();
  });

  it('closes an analysis still waiting once Hermes says his run is over, tells the pages why, and leaves one answered as it is', async () => {
    const told: unknown[] = [];
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { onAnalysis: (analysis) => told.push(analysis) });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const asked = () => desk.analyses.create({ symbol: 'AIR', period: '1D', kind: 'standard', session: 'regular', question: '', indicators: [], visible: null }, SIMULATED_NOW).id;
    const delivered = (id: string) => `sha256:${id}`;
    const ended = (body: unknown, token = TOKEN) =>
      fetch(`http://${HOST}:${PORT}${RUN_ENDED_PATH}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((answer) => answer.status);
    const [broke, silent, answered] = [asked(), asked(), asked()];
    for (const id of [broke, silent, answered]) desk.analyses.sent(id, delivered(id));
    desk.analyses.record(answered, { answer: 'Haussier.', bias: 'haussier', chosenIndicators: [], drawingIds: [], plan: null }, SIMULATED_NOW);
    expect(await ended({ delivery: delivered(broke), said: '' }, 'wrong')).toBe(401);
    expect(await ended({ said: '' })).toBe(400);
    // A run on something else than an analysis: the weekly review, an alert.
    expect(await ended({ delivery: 'sha256:other', said: 'Done.' })).toBe(204);
    expect(told).toEqual([]);
    for (const [id, said] of [[broke, 'Billing or credits exhausted: HTTP 402'], [silent, 'Pick a different model with /model.\n\nProvider said: HTTP 400: not a valid model ID'], [answered, 'Recorded.']] as const) expect(await ended({ delivery: delivered(id), said })).toBe(204);
    expect(told).toEqual([
      expect.objectContaining({ id: broke, status: 'failed', answer: expect.stringContaining('plus de crédit') }),
      expect.objectContaining({ id: silent, status: 'failed', answer: 'Hermes s’est arrêté sans analyse : HTTP 400: not a valid model ID' }),
    ]);
    expect(desk.analyses.get(answered)).toMatchObject({ status: 'done', answer: 'Haussier.' });
  });

  it('stays closed until a token exists, and closes again when the settings say so', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    expect(await desk.mcp.apply({ enabled: true, host: HOST, port: PORT })).toMatchObject({ state: 'off', error: expect.stringContaining('jeton') });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    expect(await desk.mcp.apply({ enabled: false, host: HOST, port: PORT })).toMatchObject({ state: 'off', error: null });
    await expect(fetch(`http://${HOST}:${PORT}${MCP_PATH}`, { method: 'POST' })).rejects.toThrow();
  });
});

describe('MCP tools for Hermes, each one', () => {
  it('reads the account, the company, the observation, the alerts and the notes, and keeps a note', async () => {
    const company = { name: 'Airbus SE', sector: 'Industrials' };
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {
      company: async (symbol) => (symbol === 'AIR' ? (company as never) : null),
      liveJournal: createJournalReader(openDatabase(':memory:'), () => ({ takenAt: SIMULATED_NOW - 86_400_000, nav: 27_131, positions: [{ symbol: 'ANT', currency: 'USD', qty: 37, avgCost: 80.5 }] })),
    });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    desk.observation.start(30);
    desk.alertLog.record({ key: 'margin-low', message: 'Réserve de marge basse' }, null, SIMULATED_NOW - 3_600_000);
    const client = await connected();
    const call = async (name: string, args: Record<string, unknown> = {}) => json(await client.callTool({ name, arguments: args }));

    expect(await call('get_account')).toMatchObject({ account: { baseCurrency: 'EUR' }, limits: { TRADE_RISK_PCT: expect.any(Number) } });
    // The real account from its journal, the desk being on the paper one: empty here, and said to be the journal's.
    expect(await call('get_account', { account: 'live' })).toMatchObject({ source: 'journal', mode: 'live', positionsConfirmed: true, lastValue: { nav: 27_131 }, positions: [{ symbol: 'ANT', side: 'LONG', qty: 37, avgCost: 80.5, stop: null }] });
    expect(await call('list_trades', { account: 'live', status: 'all' })).toMatchObject({ trades: [] });
    // The symbol as Hermes types it: trimmed, in capitals.
    expect(await call('get_company', { symbol: ' air ' })).toEqual(company);
    expect(await call('get_company', { symbol: 'TTE' })).toBeNull();
    expect(await call('get_observation_report')).toMatchObject({ active: true, window: { since: expect.any(String) }, report: { orders: 0, limitChanges: [] } });
    expect(await call('list_alerts', { days: 1 })).toMatchObject([{ message: 'Réserve de marge basse' }]);
    expect(await call('record_coaching_note', { kind: 'note', body: 'Trop de trades le vendredi.' })).toMatchObject({ recorded: true, id: expect.any(Number) });
    expect(await call('list_coaching_notes', { limit: 5 })).toMatchObject([{ kind: 'note', body: 'Trop de trades le vendredi.' }]);
    await client.close();
  });

  it('refuses a trade it does not know, an open one, and a verdict citing an unknown rule', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    // Opened, not closed: not to be judged yet.
    desk.executions.record([fill('open-1', 'BUY', 150, 0)]);
    const client = await connected();
    const review = { trade_id: 'open-1', verdict: 'plan_followed', reasons: 'x' };
    expect(await client.callTool({ name: 'get_trade', arguments: { trade_id: 'nope' } })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'record_review', arguments: { ...review, trade_id: 'nope' } })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'record_review', arguments: review })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'record_review', arguments: { ...review, broken_rules: ['ghost'] } })).toMatchObject({ isError: true });
    await client.close();
  });

  it('answers 404 off its path, and says when its port is taken', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    expect((await fetch(`http://${HOST}:${PORT}/elsewhere`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    const other = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    other.hermes.setToken(TOKEN);
    expect(await other.mcp.apply({ enabled: true, host: HOST, port: PORT })).toMatchObject({ state: 'error', error: expect.stringContaining('Écoute impossible') });
    await other.mcp.close();
  });
});
