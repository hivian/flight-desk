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
  outcome: { closeAt: null, close5: null, close20: null, planHit: null },
  chosenIndicators: [],
  drawingIds: [],
  plan: null,
  requestedAt: Date.UTC(2026, 10, 16, 9),
  answeredAt: null,
};
const done: ChartAnalysis = {
  ...base,
  id: 'a2',
  question: 'Where is the support?',
  status: 'done',
  answer: 'Bearish over three weeks.\n## Trend\nBearish below **166.18**.\n- Support at 120.39\n- Target towards 101\n## Levels\n- 120.39 — support, invalidation\n- 152.2–162.8 — target\n## Scenarios\n- Bullish: close > 141.87, then 152.\n- **Bearish**: close < 120.39.\n## Detail\nEWO −12.5, divergence.',
  bias: 'baissier',
  chosenIndicators: [{ name: 'RSI', params: [14, 14] }, { name: 'BOLL', params: [] }],
  drawingIds: ['d1', 'd2'],
};

describe('AnalysesPanel', () => {
  afterEach(() => cleanup());

  it("shows Hermes' notes on the stock, folded above the conversation, and none of the others", async () => {
    const notes = [
      { id: 2, kind: 'conversation', body: 'SPCX, 1D: waiting for the close.', writtenAt: Date.UTC(2026, 11, 20, 11), symbol: 'SPCX' },
      { id: 1, kind: 'note', body: 'BTC.USD: nothing to do.', writtenAt: Date.UTC(2026, 11, 19, 11), symbol: 'BTC.USD' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/api/coaching') ? new Response(JSON.stringify(notes), { headers: { 'content-type': 'application/json' } }) : new Response('{}', { status: 404 }))));
    try {
      render(<AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[]} error={null} asking={false} onAsk={() => undefined} onChart={() => false} waiting={0} onShowWaiting={() => undefined} onHide={() => undefined} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} />);
      expect((await screen.findByText('Hermes’ notes on SPCX (1)')).closest('details')!.textContent).toContain('SPCX, 1D: waiting for the close.');
      expect(screen.queryByText('BTC.USD: nothing to do.')).toBeNull();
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
        onChart={() => false}
        waiting={0}
        onShowWaiting={() => undefined}
        onHide={() => undefined}
        onClear={onClear}
        onRemove={onRemove}
        onPlan={() => undefined}
        onShow={onShow}
      />,
    );
    // The exchange answered goes with the next question.
    expect(screen.getByText(/with 1 previous exchange/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Question to Hermes'), { target: { value: ' Where is the support? ' } });
    // The framed analyses wait in the « Analyse » menu (a popover, out of the accessibility tree until it opens):
    // picking one only chooses it; the button launches it, then the message is back.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Standard analysis/, hidden: true }));
    expect(onAsk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Launch the analysis' }));
    expect(onAsk).toHaveBeenCalledWith('Where is the support?', 'standard');
    // A message sent with Enter or « Envoyer » is a chat: a plain answer, not the framed analysis.
    fireEvent.change(screen.getByLabelText('Question to Hermes'), { target: { value: 'And the volume?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onAsk).toHaveBeenLastCalledWith('And the volume?', 'chat');
    // Never greyed: the field, required for a message, holds an empty send back.
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Question to Hermes') as HTMLTextAreaElement).required).toBe(true);
    // The Elliott analysis: a fixed request, the typed question added to it.
    fireEvent.change(screen.getByLabelText('Question to Hermes'), { target: { value: 'And wave 4?' } });
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Elliott analysis/, hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Launch the analysis' }));
    expect(onAsk).toHaveBeenLastCalledWith(expect.stringMatching(/^Full Elliott analysis: .* And wave 4\?$/u), 'elliott');
    // The fundamental analysis: the business and its price, through the Fonda template; no text needed.
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Fundamental analysis/, hidden: true }));
    expect((screen.getByLabelText('Question to Hermes') as HTMLTextAreaElement).required).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Launch the analysis' }));
    expect(onAsk).toHaveBeenLastCalledWith(expect.stringMatching(/^Full fundamental analysis: .*Fonda template’s indicators\.$/u), 'fundamental');
    expect(onAsk).toHaveBeenCalledTimes(4);
    // The wait is told in minutes, long past the usual few here; « Annuler » removes the pending request.
    expect(screen.getByText(/Hermes has been at it for .* minutes: longer than usual\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1', status: 'pending' }));
    expect(screen.getByRole('heading', { name: 'Trend' })).toBeTruthy();
    expect(screen.getByText('166.18').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem').some((li) => li.textContent === 'Support at 120.39')).toBe(true);
    // The verdict in ink; the levels as a column of prices; the scenarios in their side's colour; the detail folded.
    expect(screen.getByText('Bearish over three weeks.').className).toContain('text-ink');
    expect(screen.getByText('120.39').className).toContain('tabular-nums');
    expect(screen.getByText('152.2–162.8').className).toContain('tabular-nums');
    expect(screen.getByText('Bullish:').className).toContain('text-good');
    expect(screen.getByText('Bearish:').className).toContain('text-critical');
    const detail = screen.getByText('Detail').closest('details')!;
    expect(detail.open).toBe(false);
    expect(detail.textContent).toContain('EWO −12.5');
    expect(screen.getAllByText('Hermes').length).toBeGreaterThan(0);
    expect(screen.getByText('bearish')).toBeTruthy();
    expect(screen.getByText('RSI, BOLL in place of the indicators, 2 drawings')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show on the chart' }));
    expect(onShow).toHaveBeenCalledWith(done);
    // Read as a chat, the oldest first: the answered exchange, then the pending one.
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete the analysis and its drawings' })[0]!);
    expect(onRemove).toHaveBeenCalledWith(done);
    // Cleared after a confirmation: the next question starts fresh.
    fireEvent.click(screen.getByRole('button', { name: 'Clear the conversation' }));
    expect(onClear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('offers to make the ticket’s plan of an analysis that proposes a trade', () => {
    const onPlan = vi.fn();
    const planned = { ...done, id: 'a3', plan: { entry: 120, stop: 126.5, target: 105, invalidation: 'Close above 126.50.' } };
    render(
      <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[done, planned]} error={null} asking={false} onAsk={() => undefined} onChart={() => false} waiting={0} onShowWaiting={() => undefined} onHide={() => undefined} onClear={() => undefined} onRemove={() => undefined} onPlan={onPlan} onShow={() => undefined} />,
    );
    expect(screen.getByText('Entry 120.00, stop 126.50, target 105.00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Make a plan' }));
    expect(onPlan).toHaveBeenCalledWith(planned);
  });

  // Pressed on a chart that already held it all, the button seemed dead (24 Dec. 2026).
  it('offers to take an analysis off the chart that shows it whole, and to show what he drew as he answered', () => {
    const onShow = vi.fn();
    const onHide = vi.fn();
    const onShowWaiting = vi.fn();
    const panel = (shown: boolean, waiting: number, analysis: ChartAnalysis = done) => (
      <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[analysis]} error={null} asking={false} onAsk={() => undefined} onChart={() => shown && 'whole'} waiting={waiting} onShowWaiting={onShowWaiting} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={onShow} onHide={onHide} />
    );
    const { rerender } = render(panel(true, 0));
    expect(screen.queryByRole('button', { name: 'Show on the chart' })).toBeNull();
    screen.getByText('RSI, BOLL, 2 drawings');
    fireEvent.click(screen.getByRole('button', { name: 'Hide from the chart' }));
    expect(onHide).toHaveBeenCalled();
    // Nothing drawn, nothing to hide.
    rerender(panel(true, 0, { ...done, drawingIds: [] }));
    expect(screen.queryByRole('button', { name: /the chart$/ })).toBeNull();
    rerender(panel(true, 2));
    screen.getByText('2 drawings by Hermes');
    fireEvent.click(screen.getByRole('button', { name: 'Show on the chart' }));
    expect(onShowWaiting).toHaveBeenCalled();
    expect(onShow).not.toHaveBeenCalled();
  });

  // 25 Dec. 2026: a phone had no way to take them off, nor a desk whose unit of time had changed since.
  it.each([
    ['desk', 'whole', ['Hide from the chart']],
    ['desk', 'drawings', ['Show on the chart', 'Hide from the chart']],
    ['desk', false, ['Show on the chart']],
    ['phone', 'whole', ['Show on the chart', 'Hide from the chart']],
    ['phone', 'drawings', ['Show on the chart', 'Hide from the chart']],
    ['phone', false, ['Show on the chart']],
  ] as const)('always offers to take off the drawings that are on the chart (%s, %s)', (device, onChart, names) => {
    if (device === 'phone') vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    try {
      const onHide = vi.fn();
      const panel = (analysis: ChartAnalysis) => (
        <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[analysis]} error={null} asking={false} onAsk={() => undefined} onChart={() => onChart} waiting={0} onShowWaiting={() => undefined} onHide={onHide} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} />
      );
      const { rerender } = render(panel(done));
      expect(screen.getAllByRole('button', { name: /the chart$/ }).map((b) => b.textContent)).toEqual(names);
      for (const hide of screen.queryAllByRole('button', { name: 'Hide from the chart' })) fireEvent.click(hide);
      expect(onHide).toHaveBeenCalledTimes(onChart ? 1 : 0);
      // Nothing drawn, nothing to take off.
      rerender(panel({ ...done, drawingIds: [] }));
      expect(screen.queryByRole('button', { name: 'Hide from the chart' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Its focus gone with it, Escape no longer reached the window.
  it.each([
    [false, 'Show on the chart', 'whole', 'Hide from the chart'],
    ['whole', 'Hide from the chart', false, 'Show on the chart'],
    ['drawings', 'Hide from the chart', false, 'Show on the chart'],
  ] as const)('keeps the focus on the analysis once it is shown or hidden (%s, %s)', (before, pressed, after, left) => {
    const panel = (onChart: 'whole' | 'drawings' | false) => (
      <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[done]} error={null} asking={false} onAsk={() => undefined} onChart={() => onChart} waiting={0} onShowWaiting={() => undefined} onHide={() => undefined} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} />
    );
    const { rerender } = render(panel(before));
    const button = screen.getByRole('button', { name: pressed });
    button.focus();
    fireEvent.click(button);
    rerender(panel(after));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: left }));
  });

  it('shows a request given up as a failure, with its reason', () => {
    const failed: ChartAnalysis = { ...base, id: 'a4', status: 'failed', answer: 'Hermes did not answer within 30 minutes. Ask again.', answeredAt: base.requestedAt + 1 };
    render(
      <AnalysesPanel hidden={false} symbol="SPCX" period="1D" shownIndicators={0} list={[failed]} error={null} asking={false} onAsk={() => undefined} onChart={() => false} waiting={0} onShowWaiting={() => undefined} onHide={() => undefined} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Ask again.');
    expect(screen.queryByText('Show on the chart')).toBeNull();
    expect(screen.getByText(/new conversation/)).toBeTruthy();
  });

  it('tells an answer just in on a banner, opened by a click, closed by its cross', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    render(<AnalysisBanner analysis={done} onOpen={onOpen} onClose={onClose} />);
    const opener = screen.getByRole('button', { name: 'Open the analysis of SPCX on the chart' });
    expect(opener.textContent).toContain('Analysis of SPCX on 1 day: bearish');
    expect(opener.textContent).toContain('Bearish over three weeks.');
    fireEvent.click(opener);
    expect(onOpen).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Close the banner' }));
    expect(onClose).toHaveBeenCalledOnce();
    cleanup();
    render(<AnalysisBanner analysis={{ ...done, status: 'failed', answer: 'Hermes did not answer within 30 minutes. Ask again.' }} onOpen={onOpen} onClose={onClose} />);
    expect(screen.getByRole('button', { name: 'Open the analysis of SPCX on the chart' }).textContent).toContain('No answer from Hermes on SPCX');
  });

  it('names on the bubble what waits there, and toggles the window', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<HermesBubble open={false} pending={false} unread={2} onToggle={onToggle} />);
    const bubble = screen.getByRole('button', { name: 'Ask Hermes, 2 answers from Hermes to read' });
    expect(bubble.getAttribute('aria-expanded')).toBe('false');
    expect(bubble.textContent).toContain('2');
    fireEvent.click(bubble);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<HermesBubble open pending unread={0} onToggle={onToggle} />);
    expect(screen.getByRole('button', { name: 'Ask Hermes, Hermes is analysing the chart…' }).getAttribute('aria-expanded')).toBe('true');
    rerender(<HermesBubble open={false} pending={false} unread={0} onToggle={onToggle} />);
    expect(screen.getByRole('button', { name: 'Ask Hermes' }).textContent).toBe('Ask Hermes');
  });

  it('closes the window on Escape and on its cross, keeping its content mounted', () => {
    const onClose = vi.fn();
    render(
      <HermesWindow open={false} onClose={onClose}>
        <p>the conversation</p>
      </HermesWindow>,
    );
    fireEvent.keyDown(screen.getByText('the conversation'), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close Hermes’ window', hidden: true }));
    expect(onClose).toHaveBeenCalledTimes(2);
    // Enlarged and back, its content kept.
    const content = screen.getByText('the conversation').parentElement!;
    expect(content.className).toContain('h-[min(640px');
    fireEvent.click(screen.getByRole('button', { name: 'Enlarge Hermes’ window', hidden: true }));
    expect(content.className).toContain('h-[calc(100dvh-120px)]');
    expect(content.closest('dialog')!.className).toContain('w-[min(960px');
    fireEvent.click(screen.getByRole('button', { name: 'Shrink Hermes’ window', hidden: true }));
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
        <AnalysesPanel hidden={!open} symbol="SPCX" period="1D" shownIndicators={0} list={[done]} error={null} asking={false} onAsk={() => undefined} onChart={() => false} waiting={0} onShowWaiting={() => undefined} onHide={() => undefined} onClear={() => undefined} onRemove={() => undefined} onPlan={() => undefined} onShow={() => undefined} voice={<button type="button">Talk</button>} />
      </HermesWindow>
    );
    const { rerender } = render(page(true));
    expect(document.querySelector('dialog')).toBeNull();
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question to Hermes' });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).not.toBe(field);
    screen.getByRole('button', { name: 'Talk' });
    // What goes with the question scrolls with the conversation, out of the thumb's way.
    expect(screen.getByText(/.*, .*, .* and the visible range, .*/).closest('form')).toBeNull();
    fireEvent.change(field, { target: { value: 'And now?' } });
    rerender(page(false));
    expect(screen.getByRole('region', { name: 'Hermes', hidden: true }).className).toContain('hidden');
    rerender(page(true));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Question to Hermes' }).value).toBe('And now?');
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
