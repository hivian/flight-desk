// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { HermesSettings, HermesSettingsChange } from '../../../shared/schemas.ts';
import { HermesSettingsForm } from './HermesSettingsForm.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ROUTE = { enabled: false, url: null, secretSet: false };
const START: HermesSettings = {
  mcp: { enabled: true, host: '172.30.0.1', port: 8652, tokenSet: false, status: { state: 'off', error: null, lastCallAt: null } },
  reviews: ROUTE, analyses: ROUTE, trader: ROUTE,
};
const setUp = () => {
  let settings = START;
  const saved: HermesSettingsChange[] = [];
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method) asked.push(`${init.method} ${url}`);
      if (url === API.mcpToken) {
        settings = { ...settings, mcp: { ...settings.mcp, tokenSet: init!.method === 'POST' } };
        return json(init!.method === 'POST' ? { token: `token-${asked.length}`, settings } : settings);
      }
      if (init?.method === 'PUT') saved.push(JSON.parse(init.body as string));
      return json(settings);
    }),
  );
  const { container } = render(<HermesSettingsForm />);
  return { saved, asked, container };
};
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the link with Hermes', () => {
  it('makes a token, shown this once to be copied; replaced or revoked only after asking', async () => {
    const written = vi.fn();
    vi.stubGlobal('navigator', { language: 'fr-FR', languages: ['fr-FR'], clipboard: { writeText: written } });
    const { asked, container } = setUp();
    await screen.findByText('None: the connection stays closed.');
    // The first one takes nothing away: no question.
    await press('Generate a token');
    expect((screen.getByLabelText('New token') as HTMLInputElement).value).toBe('token-1');
    await press('Copy');
    expect(written).toHaveBeenCalledWith('token-1');

    await press('Replace the token');
    expect(asked).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(asked).toHaveLength(1);
    await press('Revoke');
    expect(screen.getByText('Hermes loses all access to the desk.')).toBeTruthy();
    await press('Revoke the token');
    expect(asked).toEqual([`POST ${API.mcpToken}`, `DELETE ${API.mcpToken}`]);
    expect(screen.queryByLabelText('New token')).toBeNull();
    // What goes in Hermes' configuration names the variable, never the token.
    expect(container.querySelector('pre')!.textContent).toContain('url: http://172.30.0.1:8652/mcp');
    expect(container.querySelector('pre')!.textContent).toContain('Bearer ${FLIGHT_DESK_MCP_TOKEN}');
  });

  it('saves the connection and the routes, a secret left empty kept', async () => {
    const { saved } = setUp();
    fireEvent.change(await screen.findByLabelText('Port'), { target: { value: '8700' } });
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: ' 127.0.0.1 ' } });
    fireEvent.click(screen.getByLabelText(/Send my questions to Hermes/));
    fireEvent.change(screen.getAllByLabelText('Webhook address')[0]!, { target: { value: ' http://127.0.0.1:8645/webhooks/analyst ' } });
    fireEvent.click(screen.getByLabelText(/Ask Hermes for a review when the observation ends/));
    await press('Save');
    expect(saved).toEqual([
      {
        mcpEnabled: true, mcpHost: '127.0.0.1', mcpPort: 8700,
        analyses: { enabled: true, url: 'http://127.0.0.1:8645/webhooks/analyst' },
        reviews: { enabled: true, url: null },
        trader: { enabled: false, url: null },
      },
    ]);
    expect(screen.getByText('Saved.')).toBeTruthy();
  });
});
