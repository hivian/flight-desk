// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { MailStatus } from '../../../shared/schemas.ts';
import { MailForm } from './MailForm.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const OFF: MailStatus = { configured: false, host: null, port: null, user: null, from: null, to: null };
const ON: MailStatus = { configured: true, host: 'smtp.exemple.com', port: 587, user: 'moi', from: 'desk@exemple.com', to: 'moi@exemple.com' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the alerts by mail', () => {
  it('take an account, its password as typed, say its refusal, try a mail and forget the account', async () => {
    let status = OFF;
    let refuse: string | null = 'Le port : un nombre, 587 ou 465 le plus souvent.';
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
      const typed = { 'Serveur SMTP': ' smtp.exemple.com ', Port: '587', Identifiant: 'moi', 'Mot de passe': ' avec espaces ', Expéditeur: 'desk@exemple.com', Destinataire: 'moi@exemple.com' };
      for (const [label, value] of Object.entries(typed)) fireEvent.change(await screen.findByLabelText(label), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    };
    await fill();
    expect((await screen.findByRole('alert')).textContent).toMatch(/587 ou 465/);
    refuse = null;
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Vers moi@exemple.com, par smtp.exemple.com:587.');
    // The password keeps its spaces, the rest loses the ones a paste brings.
    expect(sent.at(-1)).toEqual({ host: 'smtp.exemple.com', port: '587', user: 'moi', password: ' avec espaces ', from: 'desk@exemple.com', to: 'moi@exemple.com' });
    expect(document.body.innerHTML).not.toContain('avec espaces');

    fireEvent.click(screen.getByRole('button', { name: 'Envoyer un mail d’essai' }));
    expect((await screen.findByRole('status')).textContent).toBe('Mail d’essai envoyé à moi@exemple.com.');
    refuse = 'Le serveur refuse le mot de passe.';
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer un mail d’essai' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Le serveur refuse le mot de passe.');
    refuse = null;
    fireEvent.click(screen.getByRole('button', { name: 'Retirer' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Envoyer un mail d’essai' })).toBeNull());
  });
});
