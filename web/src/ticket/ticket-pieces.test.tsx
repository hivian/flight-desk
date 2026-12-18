// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tickRule } from '../../../shared/risk.ts';
import { Confirmation } from './OrderRecap.tsx';
import { PriceField } from './PriceField.tsx';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);

describe('ticket pieces', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('takes a price typed with a comma on Enter or on leaving, on the tick, and puts the one before back on Escape or nonsense', () => {
    const onCommit = vi.fn();
    render(<PriceField level="stop" value={149} hint="" tickOf={tickOf} onCommit={onCommit} />);
    const field = screen.getByRole('textbox');
    expect((field as HTMLInputElement).value).toBe('149,00');
    fireEvent.change(field, { target: { value: '148,519' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onCommit).toHaveBeenLastCalledWith(148.52);
    fireEvent.change(field, { target: { value: '147' } });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenLastCalledWith(147);
    fireEvent.change(field, { target: { value: '146' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect((field as HTMLInputElement).value).toBe('149,00');
    fireEvent.change(field, { target: { value: 'abc' } });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('holds the confirm button a moment after the summary opens, longer with real money, which it says loud', () => {
    vi.useFakeTimers();
    const onConfirm = vi.fn();
    const { unmount } = render(<Confirmation mode="paper" onConfirm={onConfirm} onBack={() => undefined}>Récap</Confirmation>);
    const confirm = screen.getByRole('button', { name: /Confirmer l'envoi/ });
    expect(confirm).toHaveProperty('disabled', true);
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => void vi.advanceTimersByTime(700));
    expect(confirm).toHaveProperty('disabled', false);
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    unmount();

    const onBack = vi.fn();
    render(<Confirmation mode="live" onConfirm={onConfirm} onBack={onBack}>Récap</Confirmation>);
    expect(screen.getByRole('alert').textContent).toMatch(/Compte réel/);
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByRole('button', { name: /Confirmer l'envoi \(1 s\)/ })).toHaveProperty('disabled', true);
    act(() => void vi.advanceTimersByTime(1100));
    expect(screen.getByRole('button', { name: "Confirmer l'envoi" })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Revenir au ticket' }));
    expect(onBack).toHaveBeenCalled();
  });
});
