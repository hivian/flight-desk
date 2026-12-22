// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartAnalysis } from '../../../shared/schemas.ts';
import { AnalysesPanel, AnalysisBanner, HermesBubble, HermesWindow } from './AnalysesPanel.tsx';
import { answerElsewhereOf } from './use-hermes-desk.ts';

const base: ChartAnalysis = {
  id: 'a1',
  symbol: 'SPCX',
  period: '1D',
  kind: 'standard',
  question: '',
  indicators: [],
  visible: null,
  session: 'regular',
  status: 'pending',
  answer: null,
  bias: null,
  outcome: { closeAt: null, close5: null, close20: null, benchmarkAt: null, benchmark5: null, benchmark20: null, planHit: null },
  chosenIndicators: [],
  drawingIds: [],
  plan: null,
  requestedAt: Date.UTC(2026, 10, 16, 9),
  answeredAt: null,
};
const done: ChartAnalysis = {
  ...base,
  id: 'a2',
  question: 'Où est le support ?',
  status: 'done',
  answer: 'Baissier à trois semaines.\n## Tendance\nBaissière sous **166,18**.\n- Support à 120,39\n- Cible vers 101\n## Niveaux\n- 120,39 — support, invalidation\n- 152,2–162,8 — cible\n## Scénarios\n- Haussier : clôture > 141,87, puis 152.\n- **Baissier** : clôture < 120,39.\n## Détail\nEWO −12,5, divergence.',
  bias: 'baissier',
  chosenIndicators: [{ name: 'RSI', params: [14, 14] }, { name: 'BOLL', params: [] }],
  drawingIds: ['d1', 'd2'],
};

describe('AnalysesPanel', () => {
  afterEach(() => cleanup());

  it("shows Hermes' notes on the stock, folded above the conversation, and none of the others", async () => {
    const notes = [
      { id: 2, kind: 'conversation', body: 'SPCX, 1D : on attend la clôture.', writtenAt: Date.UTC(2026, 11, 20, 11), symbol: 'SPCX' },
      { id: 1, kind: 'note', body: 'BTC.USD : rien à faire.', writtenAt: Date.UTC(2026, 11, 19, 11), symbol: 'BTC.USD' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/api/coaching') ? new Response(JSON.stringify(notes), { headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 }))));
    try {
      render(<AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[]} error={null} asking={false} onAsk={() => undefined} shownId={null} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} />);
      expect((await screen.findByText('Notes de Hermes sur SPCX (1)')).closest('details')!.textContent).toContain('SPCX, 1D : on attend la clôture.');
      expect(screen.queryByText('BTC.USD : rien à faire.')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sends the question, shows what is pending, and Hermes’ answer with its indicators and drawings', () => {
    const onAsk = vi.fn();
    const onRemove = vi.fn();
    const onShow = vi.fn();
    const onClear = vi.fn();
    render(
      <AnalysesPanel
        hidden={false}
        symbol="SPCX"
        period="1D"
        shownIndicators={3}
        list={[base, done]}
        error={null}
        asking={false}
        onAsk={onAsk}
        shownId={done.id}
        onClear={onClear}
        onRemove={onRemove}
        onPlan={() => undefined}
        onShow={onShow}
      />,
    );
    // The exchange answered goes with the next question.
    expect(screen.getByText(/avec 1 échange précédent/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Question à Hermes'), { target: { value: ' Où est le support ? ' } });
    // The framed analyses wait in the « Analyse » menu (a popover, out of the accessibility tree until it opens):
    // picking one only chooses it; the button launches it, then the message is back.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Analyse standard/, hidden: true }));
    expect(onAsk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Lancer l’analyse' }));
    expect(onAsk).toHaveBeenCalledWith('Où est le support ?', 'standard');
    // A message sent with Enter or « Envoyer » is a chat: a plain answer, not the framed analysis.
    fireEvent.change(screen.getByLabelText('Question à Hermes'), { target: { value: 'Et le volume ?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(onAsk).toHaveBeenLastCalledWith('Et le volume ?', 'chat');
    // Never greyed: the field, required for a message, holds an empty send back.
    expect((screen.getByRole('button', { name: 'Envoyer' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Question à Hermes') as HTMLTextAreaElement).required).toBe(true);
    // The Elliott analysis: a fixed request, the typed question added to it.
    fireEvent.change(screen.getByLabelText('Question à Hermes'), { target: { value: 'Et la vague 4 ?' } });
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Analyse Elliott/, hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Lancer l’analyse' }));
    expect(onAsk).toHaveBeenLastCalledWith(expect.stringMatching(/^Analyse Elliott complète : .* Et la vague 4 \?$/u), 'elliott');
    // The fundamental analysis: the business and its price, through the Fonda template; no text needed.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Analyse fondamentale/, hidden: true }));
    expect((screen.getByLabelText('Question à Hermes') as HTMLTextAreaElement).required).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Lancer l’analyse' }));
    expect(onAsk).toHaveBeenLastCalledWith(expect.stringMatching(/^Analyse fondamentale complète : .*modèle Fonda\.$/u), 'fundamental');
    expect(onAsk).toHaveBeenCalledTimes(4);
    // The wait is told in minutes, long past the usual few here; « Annuler » removes the pending request.
    expect(screen.getByText(/plus long que d’habitude/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', status: 'pending' }));
    expect(screen.getByRole('heading', { name: 'Tendance' })).toBeTruthy();
    expect(screen.getByText('166,18').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem').some((li) => li.textContent === 'Support à 120,39')).toBe(true);
    // The verdict in ink; the levels as a column of prices; the scenarios in their side's colour; the detail folded.
    expect(screen.getByText('Baissier à trois semaines.').className).toContain('text-ink');
    expect(screen.getByText('120,39').className).toContain('tabular-nums');
    expect(screen.getByText('152,2–162,8').className).toContain('tabular-nums');
    expect(screen.getByText('Haussier :').className).toContain('text-good');
    expect(screen.getByText('Baissier :').className).toContain('text-critical');
    const detail = screen.getByText('Détail').closest('details')!;
    expect(detail.open).toBe(false);
    expect(detail.textContent).toContain('EWO −12,5');
    expect(screen.getAllByText('Hermes').length).toBeGreaterThan(0);
    expect(screen.getByText('baissier')).toBeTruthy();
    expect(screen.getByText('RSI, BOLL à la place des indicateurs, 2 tracés affichés')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Afficher sur le graphique' }));
    expect(onShow).toHaveBeenCalledWith(done);
    // Read as a chat, the oldest first: the answered exchange, then the pending one.
    fireEvent.click(screen.getAllByRole('button', { name: 'Supprimer l’analyse et ses tracés' })[0]!);
    expect(onRemove).toHaveBeenCalledWith(done);
    // Cleared after a confirmation: the next question starts fresh.
    fireEvent.click(screen.getByRole('button', { name: 'Effacer la conversation' }));
    expect(onClear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Effacer' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('offers to make the ticket’s plan of an analysis that proposes a trade', () => {
    const onPlan = vi.fn();
    const planned = { ...done, id: 'a3', plan: { entry: 120, stop: 126.5, target: 105, invalidation: 'Clôture au-dessus de 126,50.' } };
    render(
      <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[done, planned]} error={null} asking={false} onAsk={() => undefined} shownId={null} onClear={() => undefined} onRemove={() => undefined} onPlan={onPlan} onShow={() => undefined} />,
    );
    expect(screen.getByText('Entrée 120,00, stop 126,50, objectif 105,00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Faire un plan' }));
    expect(onPlan).toHaveBeenCalledWith(planned);
  });

  it('shows a request given up as a failure, with its reason', () => {
    const failed: ChartAnalysis = { ...base, id: 'a4', status: 'failed', answer: 'Sans réponse de Hermes en 30 minutes : demande abandonnée, à relancer.', answeredAt: base.requestedAt + 1 };
    render(
      <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[failed]} error={null} asking={false} onAsk={() => undefined} shownId={null} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} />,
    );
    expect(screen.getByRole('alert').textContent).toContain('demande abandonnée');
    expect(screen.queryByText('Afficher sur le graphique')).toBeNull();
    expect(screen.getByText(/conversation neuve/)).toBeTruthy();
  });

  it('tells an answer just in on a banner, opened by a click, closed by its cross', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    render(<AnalysisBanner analysis={done} onOpen={onOpen} onClose={onClose} />);
    const opener = screen.getByRole('button', { name: 'Ouvrir l’analyse de SPCX sur le graphique' });
    expect(opener.textContent).toContain('Analyse de SPCX en 1 jour : baissier');
    expect(opener.textContent).toContain('Baissier à trois semaines.');
    fireEvent.click(opener);
    expect(onOpen).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Fermer le bandeau' }));
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();
    render(<AnalysisBanner analysis={{ ...done, status: 'failed', answer: 'Sans réponse de Hermes en 30 minutes : demande abandonnée, à relancer.' }} onOpen={onOpen} onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Ouvrir l’analyse de SPCX sur le graphique' }).textContent).toContain('Analyse de SPCX abandonnée');
  });

  it('names on the bubble what waits there, and toggles the window', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<HermesBubble open={false} pending={false} unread={2} onToggle={onToggle} />);
    const bubble = screen.getByRole('button', { name: 'Demander à Hermes, 2 réponses de Hermes à lire' });
    expect(bubble.getAttribute('aria-expanded')).toBe('false');
    expect(bubble.textContent).toContain('2');
    fireEvent.click(bubble);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<HermesBubble open pending unread={0} onToggle={onToggle} />);
    expect(screen.getByRole('button', { name: 'Demander à Hermes, Hermes analyse le graphique…' }).getAttribute('aria-expanded')).toBe('true');
    rerender(<HermesBubble open={false} pending={false} unread={0} onToggle={onToggle} />);
    expect(screen.getByRole('button', { name: 'Demander à Hermes' }).textContent).toBe('Demander à Hermes');
  });

  it('closes the window on Escape and on its cross, keeping its content mounted', () => {
    const onClose = vi.fn();
    render(
      <HermesWindow open={false} onClose={onClose}>
        <p>la conversation</p>
      </HermesWindow>,
    );
    fireEvent.keyDown(screen.getByText('la conversation'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Fermer la fenêtre de Hermes', hidden: true }));
    expect(onClose).toHaveBeenCalledTimes(2);
    // Enlarged and back, its content kept.
    const content = screen.getByText('la conversation').parentElement!;
    expect(content.className).toContain('h-[min(640px');
    fireEvent.click(screen.getByRole('button', { name: 'Agrandir la fenêtre de Hermes', hidden: true }));
    expect(content.className).toContain('h-[calc(100dvh-120px)]');
    expect(content.closest('dialog')!.className).toContain('w-[min(960px');
    fireEvent.click(screen.getByRole('button', { name: 'Réduire la fenêtre de Hermes', hidden: true }));
    expect(content.closest('dialog')!.className).toContain('w-[min(400px');
  });
});

describe('Hermes’ page on a phone', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is a page, not a window, what is typed kept while another one is shown, its keyboard waiting to be asked for', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const page = (open: boolean) => (
      <HermesWindow open={open} onClose={() => undefined}>
        <AnalysesPanel hidden={!open} symbol="SPCX" period="1D" shownIndicators={0} list={[done]} error={null} asking={false} onAsk={() => undefined} shownId={null} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} voice={<button type="button">Parler</button>} />
      </HermesWindow>
    );
    const { rerender } = render(page(true));
    expect(document.querySelector('dialog')).toBeNull();
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question à Hermes' });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).not.toBe(field);
    screen.getByRole('button', { name: 'Parler' });
    // What goes with the question scrolls with the conversation, out of the thumb's way.
    expect(screen.getByText(/et la plage affichée/).closest('form')).toBeNull();
    fireEvent.change(field, { target: { value: 'Et maintenant ?' } });
    rerender(page(false));
    expect(screen.getByRole('region', { name: 'Hermes', hidden: true }).className).toContain('hidden');
    rerender(page(true));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question à Hermes' }).value).toBe('Et maintenant ?');
  });
});

describe('the answer the bubble leads to', () => {
  const answer = (id: string, symbol: string) => ({ id, symbol }) as ChartAnalysis;

  it('is the last one come in on another stock than the one on screen, none when all are on it', () => {
    expect(answerElsewhereOf([answer('a', 'NVDA'), answer('b', 'AAPL'), answer('c', 'BTC.USD')], 'BTC.USD')?.id).toBe('b');
    expect(answerElsewhereOf([answer('a', 'BTC.USD')], 'BTC.USD')).toBeNull();
    expect(answerElsewhereOf([], 'BTC.USD')).toBeNull();
  });
});
