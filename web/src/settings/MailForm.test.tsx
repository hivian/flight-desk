// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { MailStatus } from '../../../shared/schemas.ts';
import { MailForm } from './MailForm.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const OFF: MailStatus = { configured: false, host: null, port: null, user: null, from: null, to: null };
const ON: MailStatus = { configured: true, host: 'smtp.example.com', port: 587, user: 'moi', from: 'desk@example.com', to: 'me@example.com' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the alerts by mail', () => {
  it('take an account, its password as typed, say its refusal, try a mail and forget the account', async () => {
    let status = OFF;
    let refuse: string | null = 'The port: a number, 587 or 465 most often.';
    const sent: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') sent.push(JSON.parse(init.body as string));
        if (init?.method && refuse) return json({ error: refuse }, 400);
        if (init?.method === 'PUT') status = ON;
        if (init?.method === 'DELETE') status = OFF;
        return url === API.mailTest ? json({}) : json(status);
      }),
    );
    render(<MailForm />);
    const fill = async () => {
      const typed = { 'SMTP server': ' smtp.example.com ', Port: '587', Username: 'moi', 'Password': ' with spaces ', Sender: 'desk@example.com', Recipient: 'me@example.com' };
      for (const [label, value] of Object.entries(typed)) fireEvent.change(await screen.findByLabelText(label), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    };
    await fill();
    expect((await screen.findByRole('alert')).textContent).toMatch(/587 or 465/);
    refuse = null;
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('To me@example.com, through smtp.example.com:587.');
    // The password keeps its spaces, the rest loses the ones a paste brings.
    expect(sent.at(-1)).toEqual({ host: 'smtp.example.com', port: '587', user: 'moi', password: ' with spaces ', from: 'desk@example.com', to: 'me@example.com' });
    expect(document.body.innerHTML).not.toContain('with spaces');

    fireEvent.click(screen.getByRole('button', { name: 'Send a test email' }));
    expect((await screen.findByRole('status')).textContent).toBe('Test email sent to me@example.com.');
    refuse = 'The server refuses the password.';
    fireEvent.click(screen.getByRole('button', { name: 'Send a test email' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The server refuses the password.');
    refuse = null;
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send a test email' })).toBeNull());
  });
});
