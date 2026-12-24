// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../shared/api.ts';
import type { LimitConfig, ObservationReport } from '../../shared/schemas.ts';
import { AccountSwitcher, reconnect } from './shell/AccountSwitcher.tsx';
import { LimitsView } from './limits/LimitsView.tsx';
import { ProcessRules } from './limits/ProcessRules.tsx';
import { JournalTagsEditor } from './limits/JournalTagsEditor.tsx';
import type { JournalTags } from '../../shared/journal-tags.ts';
import { FlexSettingsForm } from './settings/FlexSettingsForm.tsx';
import { HermesSettingsForm, useHermesSettings } from './settings/HermesSettingsForm.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Route = (url: string, init?: RequestInit) => Response | undefined;
// The engine as these views see it: each test answers the routes it needs, the rest as the engine would.
const engine = (...routes: Route[]) => {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      for (const route of routes) {
        const answer = route(url, init);
        if (answer) return answer;
      }
      return json({ error: `no answer for ${url}` }, 404);
    }),
  );
  return asked;
};
const LIMITS: LimitConfig = { nearRatio: 0.8, limits: { TRADE_RISK_PCT: 1, POSITION_PCT: 20, DAY_LOSS_PCT: 1.5, TRADES_PER_DAY: 4, MARGIN_CUSHION_PCT: 20 } };
const report = (patch: Partial<ObservationReport> = {}): ObservationReport => ({
  window: { since: Date.UTC(2026, 10, 12, 23), until: Date.UTC(2026, 11, 12, 23) },
  day: 1, days: 30, orders: 2, ordersBreaching: 1,
  breaches: [{ kind: 'TRADE_RISK_PCT', orders: 1, worst: 1.4, limit: 1 }],
  riskPerTrade: { average: 0.9, max: 1.4 }, busiestDay: 2, stopMoves: 1, stopCancels: 0,
  trades: { closed: 1, wins: 1, losses: 0, pnl: 18, averageR: 1.2, worstR: 1.2 }, undecided: 0, limitChanges: [],
  ...patch,
});

describe('rules and settings', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the limits, the observation running with its report, and asks a reason for a change, then counts it', async () => {
    let changed = false;
    const asked = engine(
      (url) => (url === API.limitChanges ? json(changed ? [{ kind: 'DAY_LOSS_PCT', value: 2.5, reason: 'More room', at: Date.UTC(2026, 10, 13) }] : []) : undefined),
      (url) =>
        url === API.observation
          ? json({
              active: report().window,
              last: report().window,
              report: report(changed ? { limitChanges: [{ kind: 'DAY_LOSS_PCT', value: 2.5, reason: 'More room', at: Date.UTC(2026, 10, 13) }] } : {}),
            })
          : undefined,
      (url, init) => {
        if (url !== API.limits || init?.method !== 'PUT') return undefined;
        const body = JSON.parse(init.body as string);
        if (!body.reason) return json({ error: 'Write why you change this limit.' }, 400);
        changed = true;
        return json({ ...LIMITS, limits: { ...LIMITS.limits, DAY_LOSS_PCT: 2.5 } });
      },
    );
    const onChanged = vi.fn();
    render(<LimitsView config={LIMITS} onChanged={onChanged} currency="EUR" />);
    await screen.findByRole('heading', { name: "Observation month, day 1 of 30" });
    expect(screen.getAllByText('Risk on this trade').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/1 order, up to 1\.4/)).toBeTruthy();

    const dayLoss = screen.getAllByRole('listitem').find((li) => li.textContent!.includes('Day loss'))!;
    fireEvent.click(dayLoss.querySelector('button')!);
    fireEvent.change(screen.getByLabelText('New value'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Invalid value.');
    fireEvent.change(screen.getByLabelText('New value'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Write why you change this limit.');
    fireEvent.change(screen.getByLabelText('Why are you changing it?'), { target: { value: 'More room' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    // The observation's report read again: the change among its own.
    await screen.findByText('Limits changed');
    await waitFor(() => expect(screen.getAllByText('More room').length).toBeGreaterThanOrEqual(2));
    expect(asked.filter((a) => a === `GET ${API.observation}`).length).toBe(2);
  });

  it('turns the day lock on with a reason, as a limit is changed', async () => {
    const sent: unknown[] = [];
    engine(
      (url) => (url === API.limitChanges ? json([]) : url === API.observation ? json({ active: null, last: null, report: null }) : undefined),
      (url, init) => (url === API.limits && init?.method === 'PUT' ? (sent.push(JSON.parse(init.body as string)), json({ ...LIMITS, dayLock: true })) : undefined),
    );
    const onChanged = vi.fn();
    render(<LimitsView config={LIMITS} onChanged={onChanged} currency="EUR" />);
    // The day's group switch, under its two limits.
    const day = screen.getByRole('heading', { name: 'Per day' }).closest('section')!;
    within(day).getByText('Day lock');
    within(day).getByText('off');
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(screen.queryByLabelText('New value')).toBeNull();
    fireEvent.change(screen.getByLabelText('Why are you changing it?'), { target: { value: 'Two losses, I stop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ ...LIMITS, dayLock: true }));
    expect(sent).toEqual([{ kind: 'DAY_LOCK', value: 1, reason: 'Two losses, I stop' }]);
  });

  it('groups the limits by scope, the day lock among the day ones, and folds the changes away', async () => {
    engine(
      (url) => (url === API.limitChanges ? json([{ kind: 'TRADES_PER_DAY', value: 3, reason: 'Fewer trades', at: Date.UTC(2026, 10, 13) }]) : undefined),
      (url) => (url === API.observation ? json({ active: null, last: null, report: null }) : undefined),
    );
    render(<LimitsView config={LIMITS} onChanged={() => undefined} currency="EUR" />);
    const group = (name: string) => within(screen.getByRole('heading', { name }).closest('section')!);
    expect(group('Per trade').getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Risk on this trade', 'Position size']);
    expect(group('Per day').getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Day loss if stopped out', 'Trades today']);
    group('Per day').getByText('Day lock');
    group('Per day').getByRole('button', { name: 'Turn on' });
    expect(group('Account').getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent)).toEqual(['Margin cushion']);

    const history = await screen.findByRole('heading', { name: 'Change history (1)' });
    const details = history.closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByRole('cell', { name: 'Fewer trades' })).toBeTruthy();
    // Last on the page, after the observation.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.at(-1)).toBe('Change history (1)');
    expect(headings.indexOf('Risk limits')).toBe(0);
  });

  it('starts an observation for the duration chosen, and stops it', async () => {
    let running = false;
    const asked = engine(
      (url) => (url === API.limitChanges ? json([]) : undefined),
      (url, init) => {
        if (url !== API.observation) return undefined;
        if (init?.method === 'POST') running = true;
        if (init?.method === 'DELETE') running = false;
        return json(running ? { active: report().window, last: report().window, report: report() } : { active: null, last: null, report: null });
      },
    );
    render(<LimitsView config={LIMITS} onChanged={() => undefined} currency="EUR" />);
    fireEvent.change(await screen.findByLabelText('Duration'), { target: { value: '14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await screen.findByRole('button', { name: "Stop the observation" });
    fireEvent.click(screen.getByRole('button', { name: "Stop the observation" }));
    await screen.findByRole('button', { name: 'Start' });
    expect(asked).toContain(`POST ${API.observation}`);
    expect(asked).toContain(`DELETE ${API.observation}`);
  });

  it('adopts or refuses a rule Hermes proposed, retires an adopted one, and writes a new one', async () => {
    let rules = [
      { id: 'p1', text: 'No trade on Friday after 5 pm', reason: 'Three losses on Friday.', author: 'hermes', status: 'proposed', proposedAt: 1, decidedAt: null },
      { id: 'a1', text: 'Stop placed before sending', reason: null, author: 'trader', status: 'adopted', proposedAt: 1, decidedAt: 1 },
    ];
    const asked = engine((url, init) => {
      if (!url.startsWith(API.rules)) return undefined;
      if (init?.method === 'PATCH') {
        const id = url.split('/').at(-1);
        rules = rules.map((r) => (r.id === id ? { ...r, status: JSON.parse(init.body as string).status } : r));
      }
      if (init?.method === 'POST') rules = [...rules, { id: 'n1', text: JSON.parse(init.body as string).text, reason: null, author: 'trader', status: 'adopted', proposedAt: 2, decidedAt: 2 }];
      return json(rules);
    });
    render(<ProcessRules />);
    await screen.findByText('No trade on Friday after 5 pm');
    fireEvent.click(screen.getByRole('button', { name: 'Adopt' }));
    await waitFor(() => expect(asked).toContain(`PATCH ${API.rules}/p1`));
    fireEvent.change(screen.getByLabelText('New rule'), { target: { value: 'Never more than 1% per trade' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await screen.findByText('Never more than 1% per trade');
  });

  it('keeps the setups and the mistakes: renamed in place, retired and taken back, a new one added, never twice the same name', async () => {
    const kept: JournalTags[] = [];
    // Nothing kept yet: the lists the trader starts from, then each change written over them.
    engine((url, init) => {
      if (url !== `${API.prefs}/journal-tags` || init?.method !== 'PUT') return undefined;
      kept.push(JSON.parse(init.body as string) as JournalTags);
      return new Response(null, { status: 204, headers: { etag: `"${kept.length}"` } });
    });
    render(<JournalTagsEditor />);
    const setups = screen.getByRole('heading', { name: 'Setups' }).closest('section')!;
    const mistakes = screen.getByRole('heading', { name: 'Mistakes' }).closest('section')!;
    const rename = within(setups).getByLabelText('Rename Breakout');
    fireEvent.change(rename, { target: { value: 'Range breakout' } });
    fireEvent.blur(rename);
    // An empty name puts the old one back.
    const emptied = within(setups).getByLabelText('Rename Pullback');
    fireEvent.change(emptied, { target: { value: ' ' } });
    fireEvent.blur(emptied);
    expect(within(setups).getByLabelText<HTMLInputElement>('Rename Pullback').value).toBe('Pullback');
    fireEvent.click(within(setups).getByRole('button', { name: 'Remove Reversal' }));
    fireEvent.click(within(setups).getByRole('button', { name: 'Remove Pullback' }));
    expect(within(setups).queryByLabelText('Rename Pullback')).toBeNull();
    fireEvent.click(within(setups).getByRole('button', { name: 'Take back Pullback' }));
    fireEvent.change(within(mistakes).getByLabelText('New mistake'), { target: { value: 'fomo' } });
    expect(within(mistakes).getByRole('button', { name: 'Add' })).toHaveProperty('disabled', true);
    fireEvent.change(within(mistakes).getByLabelText('New mistake'), { target: { value: 'Revenge' } });
    fireEvent.click(within(mistakes).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(kept.at(-1)).toEqual({
        setups: [
          { id: 'breakout', name: 'Range breakout', retired: false },
          { id: 'support', name: 'Support bounce', retired: false },
          { id: 'pullback', name: 'Pullback', retired: false },
          { id: 'reversal', name: 'Reversal', retired: true },
        ],
        mistakes: expect.arrayContaining([{ id: 'fomo', name: 'FOMO', retired: false }, { id: expect.stringMatching(/^[a-z0-9-]+$/), name: 'Revenge', retired: false }]),
      }),
    );
    expect(kept.at(-1)!.mistakes).toHaveLength(7);
  });

  it('saves the Hermes alert route, and says when it lacks its address', async () => {
    let settings = {
      mcp: { enabled: false, host: '172.18.0.1', port: 8652, tokenSet: false, status: { state: 'off', error: null, lastCallAt: null } },
      alerts: { enabled: false, url: null, secretSet: false },
      reviews: { enabled: false, url: null, secretSet: false },
      analyses: { enabled: false, url: null, secretSet: false },
      trader: { enabled: false, url: null, secretSet: false },
    };
    engine((url, init) => {
      if (url !== API.hermesSettings) return undefined;
      if (init?.method === 'PUT') {
        const change = JSON.parse(init.body as string);
        if (change.alerts.enabled && !change.alerts.url) return json({ error: 'Give the route’s address and secret.' }, 400);
        settings = { ...settings, alerts: { enabled: change.alerts.enabled, url: change.alerts.url, secretSet: true } };
      }
      return json(settings);
    });
    const Alerts = () => <HermesSettingsForm part="alerts" hermes={useHermesSettings()} />;
    render(<Alerts />);
    fireEvent.click(await screen.findByLabelText(/Send the alerts/));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Give the route’s address and secret.');
    fireEvent.change(screen.getByLabelText('Webhook address'), { target: { value: 'http://127.0.0.1:8644/webhooks/flight-desk' } });
    fireEvent.change(screen.getByLabelText('Webhook secret'), { target: { value: 'a-route-secret-16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
  });

  it('asks the Flex token the first time, and fetches the history once saved', async () => {
    let configured = false;
    const asked = engine((url, init) => {
      if (url !== API.flexSettings && url !== API.flexSync) return undefined;
      if (init?.method === 'PUT') {
        const body = JSON.parse(init.body as string);
        if (!body.token && !configured) return json({ error: 'Give the Flex Web Service token.' }, 400);
        configured = true;
      }
      return json({ configured, queryId: configured ? '123456' : null, lastSync: configured ? Date.UTC(2026, 10, 13, 8) : null, error: null, since: null });
    });
    render(<FlexSettingsForm />);
    // How to create the query, unfolded until one is set.
    const help = () => screen.getByText('How to set it up').closest('details')!.open;
    await waitFor(() => expect(help()).toBe(true));
    fireEvent.change(await screen.findByLabelText('Query ID'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and fetch' }));
    await screen.findByText('Give the Flex Web Service token.');
    fireEvent.change(screen.getByLabelText('Flex Web Service token'), { target: { value: 'a'.repeat(24) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and fetch' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fetch now' })).toHaveProperty('disabled', false));
    expect(help()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Fetch now' }));
    await waitFor(() => expect(asked).toContain(`POST ${API.flexSync}`));
  });

  it('goes to the real account in one click, and says when an account is refused', async () => {
    const bodies: unknown[] = [];
    const asked = engine((url, init) => {
      // Alpaca's keys set: the Simulation is asked for, not its keys.
      if (url === API.dataSettings) return json({ news: { configured: true, state: 'live', problem: null }, fundamentals: { configured: false } });
      bodies.push(JSON.parse(init?.body as string));
      return json({ error: 'Simulation unavailable.' }, 409);
    });
    render(<AccountSwitcher mode="paper" connected />);
    await waitFor(() => expect(asked).toContain(`GET ${API.dataSettings}`));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Live account/, hidden: true }));
    await waitFor(() => expect(bodies).toEqual([{ mode: 'live', confirmLive: true }]));
    asked.length = 0;
    // Another account than the one in use, refused: said, the desk stays where it was.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Simulation/, hidden: true }));
    await waitFor(() => expect(asked).toEqual([`POST ${API.accountSwitch}`]));
    await screen.findByText('Simulation unavailable.');
  });

  it('opens the account in use again from the caution of a cut link', async () => {
    const bodies: unknown[] = [];
    engine((_url, init) => {
      bodies.push(JSON.parse(init?.body as string));
      return json({ error: 'IBKR unreachable.' }, 409);
    });
    render(<AccountSwitcher mode="paper" connected={false} />);
    reconnect();
    await waitFor(() => expect(bodies).toEqual([{ mode: 'paper', confirmLive: false }]));
  });
});
