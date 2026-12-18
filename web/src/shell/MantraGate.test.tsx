// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parisDay } from '../../../shared/time.ts';
import { MANTRA_READ_KEY, MANTRA_STORAGE_KEY } from './mantra.ts';
import { MantraGate } from './MantraGate.tsx';

describe('MantraGate', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    // No engine: the browser's copy, or the first words.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('moteur absent'))));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const button = () => screen.getByRole('button', { name: "J'honore", hidden: true }) as HTMLButtonElement;

  it('reads nothing until the trader writes his own lines', () => {
    render(<MantraGate />);
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  });

  it('opens its button once each question is answered by yes or no, then is not read again that day', () => {
    localStorage.setItem(MANTRA_STORAGE_KEY, JSON.stringify('Mon plan est-il écrit ?\nMon stop est-il posé ?\nEst-ce que je trade mon humeur ?\nJe ne dois rien au marché aujourd’hui.'));
    render(<MantraGate />);
    expect(screen.getByText('Je ne dois rien au marché aujourd’hui.')).toBeTruthy();
    expect(screen.queryByRole('timer', { hidden: true })).toBeNull();
    const groups = screen.getAllByRole('radiogroup', { hidden: true });
    expect(groups).toHaveLength(3);
    groups.slice(0, 2).forEach((group, i) => fireEvent.click(within(group).getByRole('radio', { name: i % 2 ? 'Non' : 'Oui', hidden: true })));
    expect(button().disabled).toBe(true);
    fireEvent.click(within(groups[2]!).getByRole('radio', { name: 'Non', hidden: true }));
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect(screen.queryByText(/rien au marché/)).toBeNull();
    expect(localStorage.getItem(MANTRA_READ_KEY)).toBe(parisDay(Date.now()));
    cleanup();
    render(<MantraGate />);
    expect(screen.queryByText(/rien au marché/)).toBeNull();
  });

  it('reads this browser’s own words, and nothing when they were emptied', () => {
    localStorage.setItem(MANTRA_STORAGE_KEY, JSON.stringify('Taille, stop, parole.'));
    render(<MantraGate />);
    expect(screen.getByText('Taille, stop, parole.')).toBeTruthy();
    // No question in them: the button is open at once.
    expect(button().disabled).toBe(false);
    cleanup();
    localStorage.setItem(MANTRA_STORAGE_KEY, JSON.stringify('  '));
    render(<MantraGate />);
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  });
});
