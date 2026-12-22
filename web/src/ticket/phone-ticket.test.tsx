// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tickRule } from '../../../shared/risk.ts';
import { Confirmation } from './OrderRecap.tsx';
import { stepPrice } from './price-step.ts';
import { SlideToSend } from './SlideToSend.tsx';
import { SendBar } from './TicketSections.tsx';
import type { OrderSubmission } from './use-order-submission.ts';

const TRACK_PX = 356;

describe('sending from a phone', () => {
  beforeEach(() => {
    HTMLElement.prototype.setPointerCapture = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(TRACK_PX);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  // The thumb has 300 px to go: the track less its own width.
  const slide = (thumb: HTMLElement, to: number, end: 'pointerUp' | 'pointerCancel' = 'pointerUp') => {
    fireEvent.pointerDown(thumb, { button: 0, pointerId: 1, clientX: 10 });
    fireEvent.pointerMove(thumb, { pointerId: 1, clientX: 10 + to });
    fireEvent[end](thumb, { pointerId: 1, clientX: 10 + to });
  };

  it('sends once the thumb is let go at the end of its way, never on a tap, a slide cut short or a touch the system takes back', () => {
    const onSend = vi.fn();
    render(<SlideToSend label="Vendre 30 AIR" disabled={false} danger={false} onSend={onSend} />);
    const thumb = screen.getByRole('slider', { name: 'Vendre 30 AIR. Glisse pour envoyer' });
    fireEvent.click(thumb);
    slide(thumb, 0);
    slide(thumb, 270);
    slide(thumb, 300, 'pointerCancel');
    expect(onSend).not.toHaveBeenCalled();
    expect(thumb.getAttribute('aria-valuenow')).toBe('0');
    slide(thumb, 285);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('lets nothing leave once held back in the middle of the gesture, the thumb back at its start', () => {
    const onSend = vi.fn();
    const { rerender } = render(<SlideToSend disabled={false} danger onSend={onSend} />);
    const thumb = screen.getByRole('slider');
    fireEvent.pointerDown(thumb, { button: 0, pointerId: 1, clientX: 10 });
    fireEvent.pointerMove(thumb, { pointerId: 1, clientX: 300 });
    rerender(<SlideToSend disabled danger onSend={onSend} />);
    expect(thumb.getAttribute('aria-valuenow')).toBe('0');
    fireEvent.pointerUp(thumb, { pointerId: 1, clientX: 320 });
    fireEvent.keyDown(thumb, { key: 'End' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('is slid by the keyboard too, step by step or to its end', () => {
    const onSend = vi.fn();
    render(<SlideToSend disabled={false} danger={false} onSend={onSend} />);
    const thumb = screen.getByRole('slider');
    for (let i = 0; i < 9; i++) fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    expect(thumb.getAttribute('aria-valuenow')).toBe('90');
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('confirms the summary by the slide, held a moment first as the desk’s button', () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    render(<Confirmation mode="live" onConfirm={onConfirm} onBack={() => undefined}>Récap</Confirmation>);
    expect(screen.queryByRole('button', { name: /Confirmer l'envoi/ })).toBeNull();
    const thumb = screen.getByRole('slider', { name: /Confirmer l'envoi \(2 s\)/ });
    slide(thumb, 300);
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(2100));
    slide(thumb, 300);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('slides the exit that leaves without a summary, and holds it while something blocks it', () => {
    const onReview = vi.fn();
    const submission = { status: { kind: 'idle' }, busy: false } as unknown as OrderSubmission;
    const bar = (blocker: string | null) => <SendBar blocker={blocker} ready="Ferme 30 des 30 actions." label="Vendre 30 AIR" mode="paper" submission={submission} onReview={onReview} slide />;
    const { rerender } = render(bar('Moteur injoignable'));
    slide(screen.getByRole('slider'), 300);
    expect(onReview).not.toHaveBeenCalled();
    expect(screen.getByText('Moteur injoignable')).toBeTruthy();
    rerender(bar(null));
    slide(screen.getByRole('slider'), 300);
    expect(onReview).toHaveBeenCalledTimes(1);
  });
});

describe('a step on a price', () => {
  const cent = tickRule({ minTick: 0.01, tickBands: [] });
  it('is a round figure near a thousandth of it, a tick at least, and lands on the tick', () => {
    expect(stepPrice(187.4, 1, cent)).toBe(187.5);
    expect(stepPrice(187.4, -1, cent)).toBe(187.3);
    expect(stepPrice(2600, 1, cent)).toBe(2602);
    expect(stepPrice(61_200, 1, cent)).toBe(61_250);
    expect(stepPrice(3.2, 1, cent)).toBe(3.21);
    expect(stepPrice(152.03, 1, tickRule({ minTick: 0.05, tickBands: [] }))).toBe(152.15);
  });
  it('never takes it to zero', () => {
    expect(stepPrice(0.01, -1, cent)).toBe(0.01);
  });
});
