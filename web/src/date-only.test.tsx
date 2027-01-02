// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../shared/api.ts';
import type { Company } from '../../shared/schemas.ts';
import type { Tokens } from './tokens.ts';

vi.mock('./shell/use-phone.ts', () => ({ usePhone: () => true }));

const answer = (answers: Record<string, unknown>) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url in answers ? new Response(JSON.stringify(answers[url]), { headers: { 'content-type': 'application/json' } }) : new Response('{"error":"absent"}', { status: 404 }))));
const shows = (text: RegExp) => vi.waitFor(() => expect(document.body.textContent).toMatch(text));

const company: Company = {
  name: 'NVIDIA',
  sector: null,
  industry: null,
  country: null,
  employees: null,
  website: null,
  earnings: [{ date: '2027-02-24', epsActual: null, epsEstimate: null }],
  dividends: [{ exDate: '2027-03-11', payDate: null, amount: 0.01 }],
  splits: [],
};

// A day without an hour is the same day wherever the browser is.
describe.each(['America/New_York', 'Europe/Paris', 'Asia/Tokyo'])('a day alone, browser in %s', (zone) => {
  const home = process.env.TZ;
  // The formatters are built when their module loads: the zone is set first, the modules loaded anew.
  beforeEach(() => {
    process.env.TZ = zone;
    vi.resetModules();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    process.env.TZ = home;
  });

  it('says the next report on its day', async () => {
    const { nextEarnings } = await import('./chart/company.ts');
    expect(nextEarnings(company, '2027-01-02')!.text).toBe('on Feb 24');
  });

  it('shows the report and the ex-dividend on their day in the phone’s bar and its menu', async () => {
    const { CompanyMenu } = await import('./topbar/CompanyMenu.tsx');
    const { container } = render(<CompanyMenu company={company} today="2027-01-02" />);
    expect(container.textContent).toContain('Earn. Feb 24');
    expect(container.textContent).toContain('Wednesday, February 24, 2027');
    expect(container.textContent).toContain('Mar 11, 2027');
  });

  it('dates a daily candle on its day', async () => {
    const { barTimeZone, chartOptions } = await import('./chart/theme.ts');
    const tokens = new Proxy({}, { get: () => '#000000' }) as Tokens;
    // As klinecharts asks: its own format, in the zone the chart is set to for the period.
    const written = (period: 'day' | 'hour', timestamp: number, template: string, type: 'crosshair' | 'xAxis') =>
      chartOptions(tokens).formatter.formatDate({ dateTimeFormat: new Intl.DateTimeFormat('en', { timeZone: barTimeZone(period) }), timestamp, template, type });
    // A daily bar is stamped at midnight UTC of its day (barTime, engine).
    const day = Date.UTC(2027, 1, 24);
    expect(written('day', day, 'YYYY-MM-DD', 'crosshair')).toBe('Wed, Feb 24, 2027');
    expect(written('day', day, 'MM-DD', 'xAxis')).toBe('Feb 24');
    // A shorter bar is a moment: the browser's clock.
    const moment = Date.UTC(2027, 1, 24, 15);
    expect(written('hour', moment, 'HH:mm', 'xAxis')).toBe(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(moment));
  });

  it('dates the statements on their days', async () => {
    const totals = { deposits: 0, withdrawals: 0, realized: 0, dividends: 0, fees: 0, net: 0 };
    answer({
      [`${API.statements}/fortuneo`]: {
        files: [{ id: 'f1', name: 'pea.csv', importedAt: Date.UTC(2026, 10, 14, 10), kind: 'titres', rows: 1, from: '2025-03-10', to: '2026-09-01' }],
        currency: 'EUR', from: '2025-03-10', to: '2026-09-01', operations: 1, invested: 0, totals, years: [], positions: [], trades: [], stats: { trades: 0, wins: 0, winRate: null, profitFactor: null, averageWin: null, averageLoss: null, best: null, worst: null, averageDays: null }, warnings: [],
      },
    });
    const { StatementsView } = await import('./analysis/StatementsView.tsx');
    render(<StatementsView broker="fortuneo" />);
    await shows(/Mar 10, 2025 – Sep 1, 2026/);
  });

  it('says since which day the Flex history runs', async () => {
    answer({ [API.flexSettings]: { configured: true, queryId: '123456', lastSync: Date.UTC(2026, 10, 13, 8), error: null, since: '2026-11-05' } });
    const { FlexSettingsForm } = await import('./settings/FlexSettingsForm.tsx');
    render(<FlexSettingsForm />);
    await shows(/History since November 5, 2026/);
  });

  it('says on which day the account history stops', async () => {
    answer({ [API.trades]: [], [API.accountHistory]: { days: [{ day: '2026-12-18', nav: 10_000, flows: 0, other: 0 }], flex: { error: 'Your Flex token has expired.' } } });
    const { PerformanceView } = await import('./analysis/PerformanceView.tsx');
    render(<PerformanceView baseCurrency="EUR" account={null} />);
    await shows(/Account history stops on December 18/);
  });

  it('says on which day a fiscal year opened', async () => {
    const { FiscalYears } = await import('./analysis/FiscalYears.tsx');
    render(<FiscalYears currency="EUR" years={[{ year: 2024, from: '2024-11-05', to: '2024-12-31', start: 0, end: 10_000, flows: 10_000, deposits: 10_000, withdrawals: 0, gain: 0, other: 0, simple: null, twr: 0, irr: null }]} />);
    expect(screen.getByText('opened on Nov 5')).toBeTruthy();
  });
});
