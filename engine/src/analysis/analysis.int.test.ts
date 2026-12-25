import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import Fastify from 'fastify';
import { createServer, type IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk, type Desk } from '../desk.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { API, MCP_PATH } from '../../../shared/api.ts';
import { addDays } from '../../../shared/time.ts';
import { ElliottStyle, type AnalysisRequest, type ChartAnalysis } from '../../../shared/schemas.ts';
import { ANALYSIS_ROUTE_MISSING, analysisMessage, registerAnalysisRoutes } from './analysis-routes.ts';
import { quarterSeries } from '../fundamentals/eulerpool.ts';
import { DESK_CLOCK } from '../mcp/common.ts';
import { MAX_PAGES } from '../mcp/analysis-tools.ts';
import { createDeskVoice } from '../voice/desk-voice.ts';
import type { Bar, ChartSession, Period } from '../../../shared/schemas.ts';

const HOST = '127.0.0.1';
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
const TOKEN = 'a-token-long-enough-for-the-test';
const request: AnalysisRequest = { symbol: 'AIR', period: '1D', kind: 'standard', question: 'Where are the supports?', indicators: [{ name: 'RSI', params: [14, 14] }], visible: null, session: 'regular' };
const json = <T>(result: Awaited<ReturnType<Client['callTool']>>) => JSON.parse((result.content as { text: string }[])[0]!.text) as T;

let desk: Desk;
afterEach(() => desk.mcp.close());

async function connected(): Promise<Client> {
  const client = new Client({ name: 'hermes-test', version: '1.0.0' });
  // One socket per request: a test's listener closes its connections, and the pooled socket of the test before would
  // be reused by the next one before the pool notices (« other side closed »).
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://${HOST}:${PORT}${MCP_PATH}`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, connection: 'close' } } }));
  return client;
}

describe('chart analyses', () => {
  it('takes a plain answer to a message of the conversation, and still wants the shape on a framed analysis', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {});
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const chat = desk.analyses.create({ ...request, kind: 'chat', question: 'And the volume?' }, SIMULATED_NOW);
    const framed = desk.analyses.create({ ...request, question: '' }, SIMULATED_NOW);
    expect(analysisMessage(chat)).toContain('Answer plainly, in a few lines, in the continuity of the exchanges, without a full analysis again; read the request with get_analysis_request and record your answer with record_chart_analysis, as free text.');
    expect(analysisMessage(framed)).toContain('Standard analysis requested (id');
    const client = await connected();
    const plain = { analysis: 'Yes: the last three sessions’ volume stays below its average, nothing new.', bias: 'haussier', indicators: [] };
    expect(json<{ error?: string }>(await client.callTool({ name: 'record_chart_analysis', arguments: { id: framed.id, ...plain } })).error).toContain('Detail');
    expect(json<{ error?: string }>(await client.callTool({ name: 'record_chart_analysis', arguments: { id: chat.id, ...plain } })).error).toBeUndefined();
    expect(desk.analyses.get(chat.id)).toMatchObject({ status: 'done', answer: plain.analysis, bias: 'haussier' });
    await client.close();
  });

  it('gives Hermes the headlines of the stocks he names, his own record, and refuses fundamentals it has not', async () => {
    const hoursAgo = (hours: number) => new Date(SIMULATED_NOW - hours * 3_600_000).toISOString();
    const item = (id: number, symbols: string[], hours: number) => ({ id, headline: `News ${id}`, summary: '', url: `https://news.test/${id}`, symbols, createdAt: hoursAgo(hours), category: 'markets' as const });
    let state: 'live' | 'offline' = 'live';
    const news = () => ({ state, problem: state === 'offline' ? 'stream cut' : null, items: [item(3, ['MSFT'], 1), item(2, ['AAPL', 'MSFT'], 2), item(1, ['AAPL'], 60)] });
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { news });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const client = await connected();
    const call = async (name: string, args: object) => json<Record<string, unknown>>(await client.callTool({ name, arguments: { ...args } }));
    expect(await call('get_news', { symbols: ['AAPL'], hours: 24 })).toMatchObject({ count: 1, items: [{ headline: 'News 2', symbols: ['AAPL', 'MSFT'], url: 'https://news.test/2' }] });
    expect(await call('get_news', { limit: 2 })).toMatchObject({ count: 2, items: [{ headline: 'News 3' }, { headline: 'News 2' }] });
    // Cut from its source, the tab still holds what it had: given with why.
    state = 'offline';
    expect(await call('get_news', { symbols: ['AAPL'] })).toMatchObject({ count: 2, feed: 'offline', problem: 'stream cut' });

    // One bearish call, right by 10 % at five sessions, its twentieth not come: listed, no rate read from one call.
    const asked = desk.analyses.create({ ...request, question: '' }, SIMULATED_NOW - 9 * 86_400_000);
    desk.analyses.record(asked.id, { answer: 'Bearish.', chosenIndicators: [], drawingIds: [], plan: null, bias: 'baissier' }, SIMULATED_NOW - 9 * 86_400_000);
    desk.analyses.score(asked.id, { closeAt: 100, close5: 90, close20: null, planHit: null });
    const record = await call('get_analysis_record', {});
    expect(record.recent).toEqual([expect.objectContaining({ symbol: 'AIR', bias: 'baissier', move5Pct: 10, move20Pct: null, plan: null })]);
    expect(record.horizons).toMatchObject([{ calls: 1, right: null }, { calls: 0, right: null }]);

    expect((await call('get_fundamentals', { symbol: 'AIR' })).error).toBe('No fundamentals for AIR.');
    await client.close();
  });

  it('gives a fundamental analysis its quarters and the ratios at the close, and records the Fonda template', async () => {
    // Four quarters of 1 000 of revenue, 100 of free cash flow and 1 of EPS, 100 shares: at a close of 50, a P/S of 1,25.
    const periods = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31'];
    const fundamentals = async () => ({
      ...quarterSeries({ currency: 'EUR', quarters: periods.map((period) => ({ period, revenue: 1000, grossProfit: 700, eps: 1, ebit: 150, amortization: 50, fcf: 100, netDebt: 0, shares: 100 })), closes: [] }),
      chartPriced: false,
      closes: [{ time: SIMULATED_NOW, close: 50 }],
    });
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { fundamentals });
    desk.prefs.set('chart', { templates: [{ name: 'Fonda', indicators: [{ name: 'PS', params: [] }, { name: 'GM', params: [] }] }] }, SIMULATED_NOW);
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const asked = desk.analyses.create({ ...request, kind: 'fundamental', question: '' }, SIMULATED_NOW);
    expect(analysisMessage(asked)).toContain(', with the Fonda template’s indicators.');
    const client = await connected();
    type Pack = { request: { guide: string; requiredIndicators: { name: string }[] }; fundamentals: { currency: string; today: { close: number; pe: number; ps: number; fcfYieldPct: number }; quarters: { grossMarginPct: number }[] } };
    const pack = json<Pack>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: asked.id } }));
    expect(pack.request.requiredIndicators.map((i) => i.name)).toEqual(['PS', 'GM']);
    // How to judge a business comes with such a request, and with no other.
    expect(pack.request.guide).toMatch(/^# A fundamental analysis[\s\S]*ruleOf40/);
    const standard = desk.analyses.create({ ...request, question: '' }, SIMULATED_NOW);
    expect(json<object>(await client.callTool({ name: 'get_analysis_request', arguments: { id: standard.id } }))).not.toHaveProperty('guide');
    expect(pack.fundamentals.today).toEqual({ close: 50, pe: 12.5, ps: 1.25, fcfYieldPct: 8, evEbitda: 6.25 });
    expect(pack.fundamentals.quarters.at(-1)!.grossMarginPct).toBe(70);
    // Its indicators are the template's, whatever the analyst named.
    const answer = { analysis: 'No growth, stable margins.\n## Detail\nP/S 1.25.', bias: 'neutre', indicators: [{ name: 'RSI' }] };
    expect(json<{ error?: string }>(await client.callTool({ name: 'record_chart_analysis', arguments: { id: asked.id, ...answer } })).error).toBeUndefined();
    expect(desk.analyses.get(asked.id)!.chosenIndicators.map((i) => i.name)).toEqual(['PS', 'GM']);
    await client.close();
  });

  it('lets Hermes ask for an analysis as the buttons do: refused for a stock without bars, and without an analysis route', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {});
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const client = await connected();
    expect(json<{ error: string }>(await client.callTool({ name: 'request_analysis', arguments: { symbol: 'NOPE' } })).error).toMatch(/No bars for NOPE/);
    // The stock is followed, the route is not set: refused with the desk's own words, nothing kept pending.
    expect(json<{ error: string }>(await client.callTool({ name: 'request_analysis', arguments: { symbol: 'AIR', kind: 'fundamental' } })).error).toBe(ANALYSIS_ROUTE_MISSING);
    expect(desk.analyses.pending()).toEqual([]);
    await client.close();
  });

  it('gives up a request Hermes never answered, and refuses its late answer', () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {});
    const old = desk.analyses.create(request, SIMULATED_NOW - 31 * 60_000);
    const fresh = desk.analyses.create(request, SIMULATED_NOW - 60_000);
    expect(desk.analyses.stalePending(SIMULATED_NOW - 30 * 60_000).map((a) => a.id)).toEqual([old.id]);
    expect(desk.analyses.fail(old.id, 'No answer.', SIMULATED_NOW)).toMatchObject({ id: old.id, status: 'failed', answer: 'No answer.', answeredAt: SIMULATED_NOW });
    expect(desk.analyses.pending().map((a) => a.id)).toEqual([fresh.id]);
    expect(desk.analyses.record(old.id, { answer: 'Late.', bias: 'neutre', chosenIndicators: [], drawingIds: [], plan: null }, SIMULATED_NOW)).toBeNull();
    // Neither an exchange of the conversation nor a second failure.
    expect(desk.analyses.conversation('AIR', SIMULATED_NOW)).toEqual([]);
    expect(desk.analyses.fail(old.id, 'Again.', SIMULATED_NOW)).toBeNull();
    expect(desk.analyses.forSymbol('AIR').map((a) => a.status)).toEqual(['pending', 'failed']);
  });

  it('lets Hermes read the chart (bars, any indicator, the drawings) and answer once, with its drawings and indicators', async () => {
    const onAnalysis = vi.fn();
    const fearGreed = async () => [{ time: 0, value: 12 }];
    // A report four days before, beating its estimate by a quarter, and the next one announced.
    const company = async () => ({
      name: 'Airbus SE', sector: null, industry: null, country: null, employees: null, website: null, dividends: [], splits: [],
      earnings: [{ date: '2026-10-29', epsActual: 1.5, epsEstimate: 1.2 }, { date: '2027-01-28', epsActual: null, epsEstimate: 1.6 }],
    });
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { onAnalysis, fearGreed, company });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    // An exchange before: the conversation Hermes reads with the question.
    const earlier = desk.analyses.create({ ...request, question: 'Trend?' }, SIMULATED_NOW - 3_600_000);
    desk.analyses.record(earlier.id, { answer: 'Bullish above 140.', bias: 'haussier', chosenIndicators: [], drawingIds: [], plan: null }, SIMULATED_NOW - 3_000_000);
    // An Elliott analysis: the template's indicators, the counting protocol, the two scenarios.
    const asked = desk.analyses.create({ ...request, kind: 'elliott' }, SIMULATED_NOW);
    desk.drawings.save({ id: '3f0c9a52-6f43-4bd4-9a3e-2d6f1c8b7e10', symbol: 'AIR', tool: 'horizontalStraightLine', points: [{ timestamp: SIMULATED_NOW, value: 150 }], text: null }, SIMULATED_NOW);
    const client = await connected();

    expect(json(await client.callTool({ name: 'get_analysis_request', arguments: { id: asked.id } }))).toMatchObject({
      symbol: 'AIR',
      period: '1D',
      question: request.question,
      status: 'pending',
      conversation: [{ question: 'Trend?', answer: 'Bullish above 140.', bias: 'haussier' }],
    });
    // The bars as rows, their columns named once.
    const { columns, bars: rows } = json<{ columns: string[]; bars: [string, number, number, number, number, number][] }>(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', count: 5 } }));
    expect(columns).toEqual(['time', 'open', 'high', 'low', 'close', 'volume']);
    expect(rows).toHaveLength(5);
    const bars = rows.map(([time]) => ({ time }));
    expect(bars[0]!.time).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(await client.callTool({ name: 'get_bars', arguments: { symbol: 'NOPE', period: '1D' } })).toMatchObject({ isError: true });
    // The market's turns at three degrees, alternating highs and lows, times in Paris.
    const swung = json<{ degrees: { name: string; swings: { time: string; kind: string }[] }[] }>(await client.callTool({ name: 'get_swings', arguments: { symbol: 'AIR', period: '1D' } }));
    expect(swung.degrees.map((d) => d.name)).toEqual(['large', 'medium', 'small']);
    const small = swung.degrees[2]!.swings;
    expect(swung.degrees.map((d) => d.swings.length)).toEqual(swung.degrees.map((d) => d.swings.length).sort((a, b) => a - b));
    expect(small.length).toBeGreaterThan(2);
    expect(small[0]!.time).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(small.every((swing, i) => i === 0 || swing.kind !== small[i - 1]!.kind)).toBe(true);

    const read = json<{ times: string[]; indicators: { name: string; lines?: Record<string, unknown[]>; summary?: object; error?: string }[] }>(
      await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', count: 20, indicators: [{ name: 'RSI' }, { name: 'MACD', params: [8, 21, 5] }, { name: 'VRVP' }, { name: 'XYZ' }] } }),
    );
    expect(read.times).toHaveLength(20);
    expect(Object.keys(read.indicators[0]!.lines!)).toEqual(['RSI', 'Average']);
    expect(read.indicators[0]!.lines!.RSI).toHaveLength(20);
    expect(Object.keys(read.indicators[1]!.lines!)).toEqual(['MACD', 'Signal', 'Histogram']);
    expect(Object.keys(read.indicators[2]!.summary!)).toEqual(['POC', 'Value area high', 'Value area low']);
    expect(read.indicators[3]!.error).toMatch(/Unknown/);
    // The comparative strength against the benchmark asked, none against a stock the desk does not follow.
    const strength = json<{ indicators: { benchmark?: string; lines?: Record<string, (number | null)[]>; error?: string }[] }>(
      await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', count: 5, indicators: [{ name: 'RS', benchmark: 'TTE' }, { name: 'RS', benchmark: 'ZZZ' }, { name: 'RVOL' }] } }),
    );
    expect(strength.indicators[0]).toMatchObject({ benchmark: 'TTE' });
    expect(strength.indicators[0]!.lines!['Relative strength']!.at(-1)).toBeGreaterThan(0);
    expect(strength.indicators[1]!.error).toMatch(/No bars for ZZZ/);
    expect(strength.indicators[2]!.lines!['Relative volume']).toHaveLength(5);
    // The crypto Fear & Greed Index at each bar's close, from its own source.
    const mood = json<{ indicators: { lines?: Record<string, (number | null)[]> }[] }>(await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', count: 3, indicators: [{ name: 'FNG' }] } }));
    expect(mood.indicators[0]!.lines!['F&G']).toEqual([12, 12, 12]);
    expect(json(await client.callTool({ name: 'get_drawings', arguments: { symbol: 'AIR' } }))).toMatchObject([{ author: 'trader', tool: 'horizontalStraightLine', points: [{ price: 150 }] }]);
    // The pack: the request, the chart's unit (rows, swings, the indicators aligned with the rows), the drawings, and on
    // an Elliott analysis the unit above's swings and the sub-wave unit; values to six significant digits at most.
    type Unit = { period: string; columns: string[]; bars: (string | number)[][]; degrees: { name: string }[]; indicators?: { name: string; lines: Record<string, (number | null)[]> }[] };
    const pack = json<{ request: { id: string; kind: string; subwavePeriod: string }; chart: Unit; drawings: unknown[]; earnings?: unknown; above?: { period: string; degrees: unknown[] }; subwaves?: Unit }>(
      await client.callTool({ name: 'get_analysis_pack', arguments: { id: asked.id } }),
    );
    expect(pack.request).toMatchObject({ id: asked.id, kind: 'elliott', subwavePeriod: '4h' });
    expect(pack.chart).toMatchObject({ period: '1D', columns: ['time', 'open', 'high', 'low', 'close', 'volume'] });
    expect(pack.chart.bars[0]![0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(pack.chart.degrees.map((d) => d.name)).toEqual(['large', 'medium', 'small']);
    expect(pack.chart.indicators!.map((i) => i.name)).toEqual(['EWO']);
    const ewo = Object.values(pack.chart.indicators![0]!.lines)[0]!;
    expect(ewo).toHaveLength(pack.chart.bars.length);
    expect(ewo.every((v) => v === null || Number(v.toPrecision(6)) === v)).toBe(true);
    expect(pack.drawings).toHaveLength(1);
    // The last report's surprise while its drift may run, and the next report.
    expect(pack.earnings).toMatchObject({ available: true, lastSurprise: { date: '2026-10-29', actual: 1.5, estimate: 1.2, pct: 25, daysSince: 4 }, nextReport: '2027-01-28' });
    expect(pack.above).toMatchObject({ period: '1W' });
    expect(pack.subwaves).toMatchObject({ period: '4h', columns: ['time', 'open', 'high', 'low', 'close', 'volume'] });
    expect(pack.subwaves!.indicators!.map((i) => i.name)).toEqual(['EWO']);
    expect(await client.callTool({ name: 'get_analysis_pack', arguments: { id: 'nope' } })).toMatchObject({ isError: true });

    const day = bars.at(-1)!.time.slice(0, 10);
    const answer = {
      id: asked.id,
      analysis: 'Bullish over a month.\n## Levels\n- 140 — support\n## Detail\nRSI 55.',
      bias: 'haussier',
      indicators: [{ name: 'RSI' }, { name: 'RS', params: [50], benchmark: 'TTE' }],
      drawings: [
        { tool: 'horizontalRayLine', points: [{ time: day, price: 140 }] },
        { tool: 'anchoredVwap', points: [{ time: bars[0]!.time, price: 150 }] },
        { tool: 'elliottCorrection', points: [{ time: bars[0]!.time, price: 150 }, { time: bars[1]!.time, price: 140 }, { time: bars[2]!.time, price: 145 }, { time: day, price: 135 }], style: { degree: 'minor', color: 'series-4', width: 1, line: true } },
      ],
    };
    // A drawing with the wrong count of points, or an unknown indicator, records nothing.
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, drawings: [{ tool: 'segment', points: [{ time: day, price: 1 }] }] } })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, indicators: [{ name: 'XYZ' }] } })).toMatchObject({ isError: true });
    // The technical reading goes under « Détail »: without the heading, the answer is refused.
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, analysis: '## Trend\nSupport at 140.' } })).toMatchObject({ isError: true });
    // A plan against its bias (a bullish stop above the entry), or with no bias, records nothing either.
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, plan: { entry: 150, stop: 155, target: 170 } } })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, bias: 'neutre', plan: { entry: 150, stop: 145, target: 170 } } })).toMatchObject({ isError: true });
    // A wave count that breaks a hard rule records nothing and says which; its turns ahead of the bars stay where drawn.
    const impulse = { tool: 'elliottImpulse', points: [100, 120, 95, 150, 135, 160].map((price, i) => ({ time: addDays(day, i + 1), price })) };
    const broken = await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, drawings: [impulse] } });
    expect(broken).toMatchObject({ isError: true });
    expect((broken.content as { text: string }[])[0]!.text).toMatch(/impulse: 2\/1 by price at 125%/u);
    // Every scenario checked before writing: the patterns each fits, the rules the others break, the guidelines.
    const ahead = (values: number[]) => values.map((price, i) => ({ time: addDays(day, i + 1), price }));
    const checked = json<{ counts: { name: string; fits: string[]; running: boolean; turns: { time: string }[]; patterns: { pattern: string; broken: string[] }[] }[] }>(
      await client.callTool({
        name: 'check_wave_counts',
        arguments: { symbol: 'AIR', period: '1D', counts: [{ name: 'principal', tool: 'elliottCorrection', points: ahead([150, 140, 145, 135]) }, { name: 'alternatif', ...impulse }] },
      }),
    );
    expect(checked.counts.map((c) => [c.name, c.fits, c.running])).toEqual([['principal', ['zigzag'], false], ['alternatif', [], false]]);
    // Each count on both price scales: the zigzag holds on log too, the broken impulse breaks on log too.
    expect(checked.counts.map((c) => (c as unknown as { log: { fits: string[] } }).log.fits)).toEqual([['zigzag'], []]);
    expect(checked.counts[0]!.turns[0]!.time).toBe(`${addDays(day, 1)} 00:00`);
    expect(checked.counts[0]!.patterns[1]).toMatchObject({ pattern: 'flat', broken: [expect.stringMatching(/^B\/A by price at 50%/u)] });
    // A pattern that fits gives its guidelines met and missed with their ratios; a pattern refused, its broken rules only.
    expect(checked.counts[0]!.patterns[0]).toMatchObject({ pattern: 'zigzag', met: expect.any(Array), missed: expect.any(Array) });
    expect([...(checked.counts[0]!.patterns[0] as unknown as { met: string[]; missed: string[] }).met, ...(checked.counts[0]!.patterns[0] as unknown as { missed: string[] }).missed].some((g) => /\(\d/.test(g))).toBe(true);
    expect(checked.counts[0]!.patterns[1]).not.toHaveProperty('met');
    expect(desk.drawings.forSymbol('AIR')).toHaveLength(1);

    // The desk's Elliott Wave template: its indicators are asked in the request and carried by every analysis.
    desk.prefs.set('chart', { templates: [{ id: 't1', name: 'Elliott Wave', favorite: false, indicators: [{ name: 'EWO', params: [5, 35] }, { name: 'VRVP', params: [150, 70, 30] }] }] }, SIMULATED_NOW);
    expect(json<{ requiredIndicators: unknown; subwavePeriod: string }>(await client.callTool({ name: 'get_analysis_request', arguments: { id: asked.id } }))).toMatchObject({ requiredIndicators: [{ name: 'EWO', params: [5, 35] }, { name: 'VRVP', params: [150, 70, 30] }], subwavePeriod: '4h' });
    // The reference the analyst holds every count to, and the template's indicators as the only ones readable.
    const [reference] = (await client.callTool({ name: 'get_wave_reference', arguments: {} })).content as { text: string }[];
    expect(reference!.text).toMatch(/## 4\. Impulse[\s\S]*## 18\. Counting method[\s\S]*## 21\. Drawing/);
    // The styles it gives are ones the desk draws.
    const styles = [...reference!.text.matchAll(/`(\{ degree: [^`]+\})`/g)].map(([, style]) => JSON.parse(style!.replace(/(\w+):/g, '"$1":')) as unknown);
    expect(styles.map((style) => ElliottStyle.safeParse(style).success)).toEqual([true, true]);
    // The news tab's headlines: on a desk without Alpaca's keys, a feed off, never « no news ».
    expect(json<{ error: string }>(await client.callTool({ name: 'get_news', arguments: { symbols: ['AIR'], hours: 24 } })).error).toMatch(/The news feed is off: no Alpaca key on the desk \(Settings › Data\)\./);
    expect(await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', indicators: [{ name: 'MA', params: [50] }] } })).toMatchObject({ isError: true });
    expect((await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', indicators: [{ name: 'EWO', params: [5, 35] }] } })).isError).toBeFalsy();
    const plan = { entry: 150, stop: 145, target: 170, invalidation: 'Close below 145.' };
    const count = { tool: 'elliottCorrection', points: [{ time: bars[0]!.time, price: 150 }, { time: bars[1]!.time, price: 140 }, { time: bars[2]!.time, price: 145 }, { time: day, price: 135 }] };
    const scenarios = [
      { name: 'haussier', drawings: [count, { tool: 'horizontalRayLine', points: [{ time: day, price: 160 }], style: { text: 'Target', textAlign: 'right', textPosition: 'above' } }] },
      { name: 'baissier', drawings: [{ tool: 'horizontalRayLine', points: [{ time: day, price: 130 }] }, count] },
    ];
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, plan, scenarios: [scenarios[0], scenarios[0]] } })).toMatchObject({ isError: true });
    // A scenario without its count is no scenario.
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, plan, scenarios: [{ name: 'haussier', drawings: [{ tool: 'horizontalRayLine', points: [{ time: day, price: 160 }] }] }] } })).toMatchObject({ isError: true });
    // The anchored VWAP the analyst drew is dropped: the trader anchors his own.
    expect(json(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, plan, scenarios } }))).toEqual({ recorded: true, drawings: 4, scenarios: ['haussier', 'baissier'], shown: 'haussier', dropped: 'anchoredVwap dropped: 1 (the analyst draws none, the trader anchors his own).' });
    const answered = desk.analyses.get(asked.id)!;
    // The template's indicators, and only them: the RSI and the RS the analyst named are left out.
    expect(answered).toMatchObject({ status: 'done', bias: 'haussier', answer: answer.analysis, plan, chosenIndicators: [{ name: 'EWO', params: [5, 35] }, { name: 'VRVP', params: [150, 70, 30] }] });
    expect(desk.drawingSets.list().map((set) => [set.name, set.symbol, set.count]).toSorted()).toEqual([[`Elliott bearish · AIR · ${day}`, 'AIR', 2], [`Elliott bullish · AIR · ${day}`, 'AIR', 2]]);
    // The chart carries the analysis' drawings and the bullish scenario's, tagged with its set; the bearish one waits in the tree.
    const onChart = desk.drawings.forSymbol('AIR');
    expect(onChart.map((d) => d.tool)).toEqual(['horizontalStraightLine', 'horizontalRayLine', 'elliottCorrection', 'elliottCorrection', 'horizontalRayLine']);
    expect(onChart.at(-1)).toMatchObject({ text: null, set: desk.drawingSets.list().find((s) => s.name.startsWith('Elliott bullish'))!.id, points: [{ value: 160 }] });
    expect(answered.drawingIds).toHaveLength(4);
    expect(onAnalysis).toHaveBeenCalledWith(answered);
    // Once.
    expect(await client.callTool({ name: 'record_chart_analysis', arguments: answer })).toMatchObject({ isError: true });
    // Cleared, the next question starts fresh.
    expect(desk.analyses.clear('AIR').map((a) => a.id)).toEqual([asked.id, earlier.id]);
    const fresh = desk.analyses.create(request, SIMULATED_NOW + 60_000);
    expect(json(await client.callTool({ name: 'get_analysis_request', arguments: { id: fresh.id } }))).toMatchObject({ conversation: [] });
    // A standard analysis reads the chart as the trader sees it: its indicators (the RSI here) and no other, template or
    // not; and it is recorded with the chart's own indicators, whatever the analyst named.
    expect(json(await client.callTool({ name: 'get_analysis_request', arguments: { id: fresh.id } }))).toMatchObject({ kind: 'standard', requiredIndicators: [], indicators: [{ name: 'RSI', params: [14, 14] }] });
    expect(await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', indicators: [{ name: 'EWO' }] } })).toMatchObject({ isError: true });
    expect((await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', indicators: [{ name: 'RSI', params: [14, 14] }] } })).isError).toBeFalsy();
    expect(json(await client.callTool({ name: 'record_chart_analysis', arguments: { ...answer, id: fresh.id, indicators: [{ name: 'EWO' }], drawings: [] } }))).toMatchObject({ recorded: true });
    expect(desk.analyses.get(fresh.id)).toMatchObject({ status: 'done', chosenIndicators: [{ name: 'RSI', params: [14, 14] }] });
    // No analysis pending: a reading outside any analysis is not bounded.
    expect((await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', indicators: [{ name: 'MA', params: [50] }] } })).isError).toBeFalsy();
    await client.close();
  });

  it('sends a request to Hermes signed, keeps none Hermes did not receive, and takes its drawings off with it', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW);
    const received: { headers: IncomingMessage['headers']; body: string }[] = [];
    const hermes = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(req.url === '/down' ? 500 : 202).end(JSON.stringify({ status: 'accepted', delivery_id: 'sha256:0a1b' }));
      });
    });
    await new Promise<void>((done) => hermes.listen(0, HOST, done));
    const { port } = hermes.address() as { port: number };
    let target: { url: string; secret: string } | null = null;
    const app = Fastify();
    registerAnalysisRoutes(app, { analyses: desk.analyses, drawings: desk.drawings, hermes: { analysisTarget: () => target }, now: () => SIMULATED_NOW });
    try {
      expect((await app.inject({ method: 'POST', url: API.analyses, payload: request })).json()).toEqual({ error: ANALYSIS_ROUTE_MISSING });

      target = { url: `http://${HOST}:${port}/webhooks/flight-desk-analyst`, secret: 'a-secret-long-enough' };
      const sent = await app.inject({ method: 'POST', url: API.analyses, payload: request });
      expect(sent.statusCode).toBe(201);
      const analysis = sent.json<ChartAnalysis>();
      expect(JSON.parse(received[0]!.body).message).toContain(`id ${analysis.id}`);
      expect(received[0]!.headers['x-webhook-signature-v2']).toMatch(/^[0-9a-f]{64}$/);
      expect(desk.analyses.delivered('sha256:0a1b')).toBe(analysis.id);

      target = { ...target, url: `http://${HOST}:${port}/down` };
      expect((await app.inject({ method: 'POST', url: API.analyses, payload: request })).statusCode).toBe(503);
      expect((await app.inject(`${API.analyses}?symbol=AIR`)).json<ChartAnalysis[]>().map((a) => a.id)).toEqual([analysis.id]);

      const drawing = { id: '9b1e2f30-7c4d-4e5f-8a6b-1c2d3e4f5a6b', symbol: 'AIR', tool: 'horizontalStraightLine' as const, points: [{ timestamp: SIMULATED_NOW, value: 140 }], text: null };
      desk.drawings.save(drawing, SIMULATED_NOW);
      desk.analyses.record(analysis.id, { answer: 'Analysis', bias: 'neutre', chosenIndicators: [], drawingIds: [drawing.id], plan: null }, SIMULATED_NOW);
      expect((await app.inject({ method: 'DELETE', url: `${API.analyses}/${analysis.id}` })).statusCode).toBe(204);
      expect(desk.drawings.forSymbol('AIR')).toEqual([]);
      expect((await app.inject(`${API.analyses}?symbol=AIR`)).json()).toEqual([]);
      // A conversation cleared at once, with Hermes' drawings; the trader's stay.
      const mine = { ...drawing, id: '3f0c9a52-6f43-4bd4-9a3e-2d6f1c8b7e10' };
      desk.drawings.save(mine, SIMULATED_NOW);
      desk.drawings.save(drawing, SIMULATED_NOW);
      const answered = desk.analyses.create(request, SIMULATED_NOW);
      desk.analyses.record(answered.id, { answer: 'Analysis', bias: 'neutre', chosenIndicators: [], drawingIds: [drawing.id], plan: null }, SIMULATED_NOW);
      desk.analyses.create(request, SIMULATED_NOW + 1);
      expect((await app.inject({ method: 'DELETE', url: `${API.analyses}?symbol=AIR` })).statusCode).toBe(204);
      expect((await app.inject(`${API.analyses}?symbol=AIR`)).json()).toEqual([]);
      expect(desk.drawings.forSymbol('AIR').map((d) => d.id)).toEqual([mine.id]);
    } finally {
      await app.close();
      await new Promise((done) => hermes.close(done));
    }
  });
});

// The IBKR double noting the hours each page of bars is read in, and failing the units told.
class HoursGateway extends IbkrDouble {
  sessions: (ChartSession | undefined)[] = [];
  failing = new Set<Period>();
  constructor() {
    super({ now: () => SIMULATED_NOW, tickMs: 0 });
  }
  override async bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]> {
    this.sessions.push(session);
    if (this.failing.has(period)) throw new Error('IBKR does not answer');
    return super.bars(symbol, period, to, session);
  }
}

describe('the chart as the trader sees it', () => {
  it('reads an analysis in the hours its chart showed with its screen, the bar tools in the chart’s hours, and the screen of the page talking', async () => {
    const gateway = new HoursGateway();
    const voice = createDeskVoice(() => undefined);
    desk = createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW, { voice });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const client = await connected();
    // A message typed on a chart showing the extended hours: the request carries them, its screen and pack read them.
    const asked = desk.analyses.create({ ...request, kind: 'chat', session: 'extended' }, SIMULATED_NOW);
    expect(json(await client.callTool({ name: 'get_analysis_request', arguments: { id: asked.id } }))).toMatchObject({
      session: 'extended',
      screen: { symbol: 'AIR', session: 'extended', bars: { available: true }, indicators: { available: true, items: [{ name: 'RSI', params: [14, 14] }] }, drawings: { available: true, items: [] }, news: { available: false } },
    });
    expect(json<{ chart: { session: string } }>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: asked.id } })).chart.session).toBe('extended');
    expect(new Set(gateway.sessions)).toEqual(new Set(['extended']));
    // A bar tool not told reads the hours the chart shows now, kept with its preferences; told, the ones asked.
    gateway.sessions = [];
    desk.prefs.set('chart', { session: 'extended' }, SIMULATED_NOW);
    expect(json(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', count: 5 } }))).toMatchObject({ session: 'extended' });
    expect(json(await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', count: 5, indicators: [{ name: 'RSI' }], session: 'regular' } }))).toMatchObject({ session: 'regular' });
    expect(gateway.sessions[0]).toBe('extended');
    expect(gateway.sessions.at(-1)).toBe('regular');
    // The screen of the page talking with Hermes, while it talks; none out of a voice turn.
    expect(json<{ error: string }>(await client.callTool({ name: 'get_screen', arguments: {} })).error).toMatch(/No page is talking with you/);
    voice.begin('page-1', 'And this support?', { symbol: 'AIR', period: '1D', session: 'regular', visible: null, indicators: [{ name: 'EWO', params: [5, 35] }], shownAnalysis: null });
    expect(json(await client.callTool({ name: 'get_screen', arguments: {} }))).toMatchObject({ symbol: 'AIR', session: 'regular', indicators: { items: [{ name: 'EWO', params: [5, 35] }] }, position: { available: true, held: { symbol: 'AIR', qty: 30 } } });
    voice.end('page-1');
    expect(await client.callTool({ name: 'get_screen', arguments: {} })).toMatchObject({ isError: true });
    await client.close();
  });

  // 25 Dec. 2026: an analysis hidden was still told as on screen, one picked as hidden.
  it('counts on screen the drawings the trader has on his chart: of the analysis he picked, of none once hidden, of the last drawn when they land by themselves', async () => {
    desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, {});
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const client = await connected();
    const answered = (minutesAgo: number, drawingIds: string[]) => {
      const at = SIMULATED_NOW - minutesAgo * 60_000;
      const analysis = desk.analyses.create({ ...request, question: '' }, at);
      for (const id of drawingIds) desk.drawings.save({ id, symbol: 'AIR', tool: 'horizontalRayLine', points: [{ timestamp: at, value: 150 }], text: null }, at);
      desk.analyses.record(analysis.id, { answer: 'Bias: up.', bias: 'haussier', chosenIndicators: [], drawingIds, plan: null }, at);
      return analysis.id;
    };
    const older = answered(30, ['older-line']);
    answered(20, ['last-line']);
    // A plain reply since, which draws nothing.
    answered(10, []);
    const asked = desk.analyses.create({ ...request, question: '' }, SIMULATED_NOW);
    type Drawn = { id: string; hidden?: boolean }[];
    const seen = (drawings: Drawn) => drawings.filter((d) => !d.hidden).map((d) => d.id);
    const onScreen = async () => {
      const { screen } = json<{ screen: { drawings: { items: Drawn } } }>(await client.callTool({ name: 'get_analysis_request', arguments: { id: asked.id } }));
      const pack = json<{ drawings: Drawn }>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: asked.id } }));
      const listed = json<Drawn>(await client.callTool({ name: 'get_drawings', arguments: { symbol: 'AIR' } }));
      expect([seen(pack.drawings), seen(listed)]).toEqual([seen(screen.drawings.items), seen(screen.drawings.items)]);
      return seen(screen.drawings.items);
    };
    const pick = (id: string | null) => desk.prefs.set('analyses-shown', { AIR: { id, at: SIMULATED_NOW } }, SIMULATED_NOW);
    expect(await onScreen()).toEqual(['last-line']);
    pick(null);
    expect(await onScreen()).toEqual([]);
    pick(older);
    expect(await onScreen()).toEqual(['older-line']);
    desk.prefs.set('hermes', { draws: false }, SIMULATED_NOW);
    expect(await onScreen()).toEqual(['older-line']);
    desk.prefs.set('analyses-shown', {}, SIMULATED_NOW);
    expect(await onScreen()).toEqual([]);
    await client.close();
  });

  it('says a part the broker or the data provider fails is unavailable, with why, and gives the rest', async () => {
    const gateway = new HoursGateway();
    const down = (what: string) => async () => {
      throw new Error(`Eulerpool answered 503 (${what}).`);
    };
    desk = createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW, { company: down('company'), fundamentals: down('fundamentals') });
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    const client = await connected();
    // The broker away on the unit asked: an analysis is not asked on bars it cannot read, and the reason is the broker's.
    gateway.failing.add('1D');
    const refused = json<{ error: string }>(await client.callTool({ name: 'request_analysis', arguments: { symbol: 'AIR', period: '1D' } }));
    expect(refused.error).toBe('Bars of AIR unavailable: IBKR does not answer');
    // The pack of an Elliott analysis: the chart's unit failing, the others and the news, drawings, position stand.
    const elliott = desk.analyses.create({ ...request, kind: 'elliott' }, SIMULATED_NOW);
    const pack = json<Record<string, { available?: boolean; reason?: string; period?: string }>>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: elliott.id } }));
    expect(pack.chart).toEqual({ available: false, source: "the desk's broker, regular hours", reason: 'IBKR does not answer' });
    expect(pack.above).toMatchObject({ available: true, period: '1W' });
    expect(pack.subwaves).toMatchObject({ available: true, period: '4h' });
    expect(pack.earnings).toMatchObject({ available: false, reason: 'Eulerpool answered 503 (company).' });
    expect(pack).toMatchObject({ drawings: [], position: { available: true }, alerts: { available: true }, news: { available: false } });
    // The unit above failing, and a fundamental analysis' figures the data provider does not give.
    gateway.failing = new Set(['1W']);
    expect(json<{ above: unknown }>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: elliott.id } })).above).toMatchObject({ available: false, reason: 'IBKR does not answer' });
    const fundamental = desk.analyses.create({ ...request, kind: 'fundamental' }, SIMULATED_NOW);
    expect(json<{ fundamentals: unknown }>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: fundamental.id } })).fundamentals).toMatchObject({ available: false, reason: 'Eulerpool answered 503 (fundamentals).' });
    await client.close();
  });
});

// The IBKR double with shorter pages, as IBKR's are on most units, a history that may start later, and a page that
// may fail: each page asked is noted with its end.
class PagedGateway extends IbkrDouble {
  asked: (number | undefined)[] = [];
  readonly options: { pageBars: number; since?: number; failPage?: number };
  constructor(options: PagedGateway['options']) {
    super({ now: () => SIMULATED_NOW, tickMs: 0 });
    this.options = options;
  }
  override async bars(symbol: string, period: Period, to?: number, session?: ChartSession): Promise<Bar[]> {
    this.asked.push(to);
    if (this.asked.length === this.options.failPage) throw new Error('IBKR does not answer');
    return (await super.bars(symbol, period, to, session)).slice(-this.options.pageBars).filter((bar) => bar.time >= (this.options.since ?? 0));
  }
}
// The whole generated history of a stock on a unit, every page of it.
async function wholeHistory(symbol: string, period: Period): Promise<Bar[]> {
  const gateway = new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 });
  let bars = await gateway.bars(symbol, period);
  for (let older = await gateway.bars(symbol, period, bars[0]!.time); older.length > 0; older = await gateway.bars(symbol, period, bars[0]!.time)) bars = [...older, ...bars];
  return bars;
}
type Read = { from?: string; to?: string; history: 'complete' | 'more'; incomplete?: { reason: string; pages?: number; error?: string; missingBefore: string } };
type BarsResult = Read & { bars: (string | number)[][] };

describe('history paged back as the chart does', () => {
  async function deskOn(gateway: IbkrDouble): Promise<Client> {
    desk = createDesk(openDatabase(':memory:'), gateway, () => SIMULATED_NOW, {});
    desk.hermes.setToken(TOKEN);
    await desk.mcp.apply({ enabled: true, host: HOST, port: PORT });
    return connected();
  }

  it('reads older pages until the count is covered, each before the oldest bar held, and says what it read', async () => {
    const all = await wholeHistory('AIR', '1D');
    const gateway = new PagedGateway({ pageBars: 100 });
    const client = await deskOn(gateway);
    const read = json<BarsResult>(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', count: 450 } }));
    // Five pages of 100, the bars in order without a double, the latest 450 of the history.
    expect(read.bars.map(([time]) => time)).toEqual(all.slice(-450).map((bar) => DESK_CLOCK.format(bar.time)));
    expect(gateway.asked).toEqual([undefined, ...[100, 200, 300, 400].map((n) => all.at(-n)!.time)]);
    expect(read).toMatchObject({ from: DESK_CLOCK.format(all.at(-450)!.time), to: DESK_CLOCK.format(all.at(-1)!.time), history: 'more' });
    expect(read).not.toHaveProperty('incomplete');
    // From a day: every bar since then, paged back to it.
    const since = json<BarsResult>(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', from: DESK_CLOCK.format(all.at(-250)!.time).slice(0, 10) } }));
    expect(since.bars).toHaveLength(250);
    expect(since.from).toBe(DESK_CLOCK.format(all.at(-250)!.time));
    // The swings and the indicators say what they read too.
    const swings = json<Read & { bars: number }>(await client.callTool({ name: 'get_swings', arguments: { symbol: 'AIR', period: '1D', count: 300 } }));
    expect(swings).toMatchObject({ bars: 300, from: DESK_CLOCK.format(all.at(-300)!.time), history: 'more' });
    const read20 = json<Read & { times: string[] }>(await client.callTool({ name: 'get_indicators', arguments: { symbol: 'AIR', period: '1D', count: 20, indicators: [{ name: 'RSI' }] } }));
    expect(read20).toMatchObject({ from: read20.times[0], to: read20.times.at(-1), history: 'more' });
    await client.close();
  });

  it('stops at the cap and at the start of the history, and says which', async () => {
    const all = await wholeHistory('AIR', '1D');
    let gateway = new PagedGateway({ pageBars: 100 });
    let client = await deskOn(gateway);
    const capped = json<BarsResult>(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', count: 1000 } }));
    expect(gateway.asked).toHaveLength(MAX_PAGES);
    expect(capped.bars).toHaveLength(MAX_PAGES * 100);
    expect(capped).toMatchObject({ history: 'more', incomplete: { reason: 'cap', pages: MAX_PAGES, missingBefore: capped.from } });
    // A count reaching before what the desk can read is refused, not checked on bars that start after it.
    const old = all.at(-900)!;
    const counts = [{ name: 'old', tool: 'elliottCorrection', points: [old, all.at(-700)!, all.at(-500)!, all.at(-300)!].map((bar, i) => ({ time: DESK_CLOCK.format(bar.time), price: i % 2 ? bar.low : bar.high })) }];
    const refused = await client.callTool({ name: 'check_wave_counts', arguments: { symbol: 'AIR', period: '1D', counts } });
    expect(refused).toMatchObject({ isError: true });
    expect((refused.content as { text: string }[])[0]!.text).toContain(`start on ${capped.from}`);
    await client.close();
    await desk.mcp.close();

    // The stock's first bar 700 bars back: the read ends there, complete.
    gateway = new PagedGateway({ pageBars: 200, since: all.at(-700)!.time });
    client = await deskOn(gateway);
    const whole = json<BarsResult>(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', count: 1000 } }));
    expect(whole.bars).toHaveLength(700);
    expect(whole).toMatchObject({ from: DESK_CLOCK.format(all.at(-700)!.time), history: 'complete' });
    expect(whole).not.toHaveProperty('incomplete');
    // A count within it, its origin older than the latest page, is set on the bars there: its first turn on a bar's high
    // or low.
    const within = counts.map((c) => ({ ...c, points: [all.at(-650)!, ...[-500, -400, -300].map((n) => all.at(n)!)].map((bar, i) => ({ time: DESK_CLOCK.format(bar.time), price: (i % 2 ? bar.low : bar.high) + (i === 0 ? 0.37 : 0) })) }));
    const checked = json<{ counts: { turns: { time: string; price: number }[] }[] }>(await client.callTool({ name: 'check_wave_counts', arguments: { symbol: 'AIR', period: '1D', counts: within } }));
    const origin = checked.counts[0]!.turns[0]!;
    const under = all.find((bar) => DESK_CLOCK.format(bar.time) === origin.time)!;
    expect([under.high, under.low]).toContain(origin.price);
    await client.close();
  });

  it('says which range is missing when a page fails part way', async () => {
    const all = await wholeHistory('AIR', '1D');
    const client = await deskOn(new PagedGateway({ pageBars: 100, failPage: 3 }));
    const cut = json<BarsResult>(await client.callTool({ name: 'get_bars', arguments: { symbol: 'AIR', period: '1D', count: 450 } }));
    expect(cut.bars).toHaveLength(200);
    expect(cut).toMatchObject({ from: DESK_CLOCK.format(all.at(-200)!.time), history: 'more', incomplete: { reason: 'failed', error: 'IBKR does not answer', missingBefore: DESK_CLOCK.format(all.at(-200)!.time) } });
    await client.close();
  });

  it('gives in the pack the range in view with its context, older than the latest page', async () => {
    const all = await wholeHistory('AIR', '1D');
    const client = await deskOn(new PagedGateway({ pageBars: 100 }));
    const asked = desk.analyses.create({ ...request, visible: { from: all.at(-350)!.time, to: all.at(-1)!.time } }, SIMULATED_NOW);
    const { chart } = json<{ chart: BarsResult & { swingsFrom: string; indicators: { lines: Record<string, unknown[]> }[] } }>(await client.callTool({ name: 'get_analysis_pack', arguments: { id: asked.id } }));
    // The 350 bars in view and the 100 before them, to the last bar; the indicators aligned with them.
    expect(chart.bars).toHaveLength(450);
    expect(chart).toMatchObject({ from: DESK_CLOCK.format(all.at(-450)!.time), to: DESK_CLOCK.format(all.at(-1)!.time), history: 'more' });
    expect(Object.values(chart.indicators[0]!.lines)[0]).toHaveLength(450);
    expect(chart.swingsFrom <= chart.from!).toBe(true);
    await client.close();
  });
});

