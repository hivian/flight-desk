// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deskDay } from '../../../shared/time.ts';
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

  it('reads nothing until the trader writes his own lines', () => {
    render(<MantraGate />);
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  });

  it('is a text and its button, questions included, and is not read again that day', () => {
    localStorage.setItem(MANTRA_STORAGE_KEY, JSON.stringify('Mon plan est-il écrit ?\nJe ne dois rien au marché aujourd’hui.'));
    render(<MantraGate />);
    expect(screen.getByText('Mon plan est-il écrit ?')).toBeTruthy();
    expect(screen.getByText('Je ne dois rien au marché aujourd’hui.')).toBeTruthy();
    expect(screen.queryByRole('radio', { hidden: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: "J'honore", hidden: true }));
    expect(screen.queryByText(/rien au marché/)).toBeNull();
    expect(localStorage.getItem(MANTRA_READ_KEY)).toBe(deskDay(Date.now()));
    cleanup();
    render(<MantraGate />);
    expect(screen.queryByText(/rien au marché/)).toBeNull();
  });

  it('reads this browser’s own words, and nothing when they were emptied', () => {
    localStorage.setItem(MANTRA_STORAGE_KEY, JSON.stringify('Taille, stop, parole.'));
    render(<MantraGate />);
    expect(screen.getByText('Taille, stop, parole.')).toBeTruthy();
    cleanup();
    localStorage.setItem(MANTRA_STORAGE_KEY, JSON.stringify('  '));
    render(<MantraGate />);
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  });
});
