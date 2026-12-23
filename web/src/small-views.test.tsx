// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FiscalYears } from './analysis/FiscalYears.tsx';
import { PeriodPicker, PeriodPrompt } from './topbar/PeriodPicker.tsx';
import { Clocks } from './topbar/Clocks.tsx';
import { MoreViews, ViewNav } from './shell/ViewNav.tsx';

const quietHermes = { pending: false, unread: 0 };

describe('small views', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('switches between the views from the left column, the one on screen pressed', () => {
    const onView = vi.fn();
    render(<ViewNav hermes={quietHermes} view="trades" onView={onView} front={null} onFront={() => {}} />);
    expect(screen.getByRole('radio', { name: 'Trades' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Graphique' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('radio', { name: 'Règles' }));
    expect(onView).toHaveBeenCalledWith('limits');
  });

  it('gives a phone « Maintenant », the lists or Hermes in the chart’s place, and the pages read less often behind the gear', () => {
    const onView = vi.fn();
    const onFront = vi.fn();
    const { rerender } = render(<ViewNav hermes={quietHermes} view="chart" onView={onView} front="now" onFront={onFront} />);
    const lit = () => screen.getAllByRole('radio', { checked: true }).map((tab) => tab.textContent);
    expect(lit()).toEqual(['Maintenant']);
    fireEvent.click(screen.getByRole('radio', { name: 'Valeurs' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Hermes' }));
    expect(onFront.mock.calls).toEqual([['lists'], ['hermes']]);
    rerender(<ViewNav hermes={{ pending: false, unread: 2 }} view="chart" onView={onView} front="lists" onFront={onFront} />);
    expect(lit()).toEqual(['Valeurs']);
    screen.getByRole('radio', { name: 'Hermes, 2 réponses de Hermes à lire' });
    rerender(<ViewNav hermes={{ pending: true, unread: 0 }} view="chart" onView={onView} front="hermes" onFront={onFront} />);
    expect(lit()).toEqual(['Hermes']);
    screen.getByRole('radio', { name: 'Hermes, Hermes analyse le graphique…' });
    cleanup();
    render(<MoreViews view="chart" onView={onView} />);
    screen.getByRole('button', { name: 'Règles et réglages' });
    expect(screen.getAllByRole('button', { hidden: true }).map((each) => each.textContent)).toEqual(['', 'Règles', 'Réglages']);
    fireEvent.click(screen.getByRole('button', { name: 'Réglages', hidden: true }));
    expect(onView).toHaveBeenCalledExactlyOnceWith('settings');
  });

  it('opens a phone’s « Carnet » on the notes to read, else on the trades, and lights it on its three views', () => {
    const onView = vi.fn();
    const { rerender } = render(<ViewNav hermes={quietHermes} view="chart" onView={onView} front={null} onFront={() => {}} unread={2} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Carnet, 2 notes de Hermes à lire' }));
    rerender(<ViewNav hermes={quietHermes} view="chart" onView={onView} front={null} onFront={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Carnet' }));
    expect(onView.mock.calls).toEqual([['journal'], ['trades']]);
    for (const [view, lit] of [['trades', 'true'], ['analysis', 'true'], ['journal', 'true'], ['lab', 'false']] as const) {
      rerender(<ViewNav hermes={quietHermes} view={view} onView={onView} front={null} onFront={() => {}} />);
      expect(screen.getByRole('radio', { name: 'Carnet' }).getAttribute('aria-checked'), view).toBe(lit);
    }
  });

  it('counts the notes of the journal not read yet on its button, said in words, nine shown at most', () => {
    const { rerender } = render(<ViewNav hermes={quietHermes} view="chart" onView={() => {}} front={null} onFront={() => {}} unread={3} />);
    const journal = screen.getByRole('radio', { name: 'Journal, 3 notes non lues' });
    expect(journal.textContent).toBe('3Journal');
    rerender(<ViewNav hermes={quietHermes} view="chart" onView={() => {}} front={null} onFront={() => {}} unread={1} />);
    screen.getByRole('radio', { name: 'Journal, 1 note non lue' });
    rerender(<ViewNav hermes={quietHermes} view="chart" onView={() => {}} front={null} onFront={() => {}} unread={12} />);
    expect(screen.getByRole('radio', { name: 'Journal, 12 notes non lues' }).textContent).toBe('9+Journal');
    rerender(<ViewNav hermes={quietHermes} view="chart" onView={() => {}} front={null} onFront={() => {}} unread={0} />);
    expect(screen.getByRole('radio', { name: 'Journal' }).textContent).toBe('Journal');
  });

  it('keeps in a narrow bar the first units it holds, the one on screen always among them', () => {
    const picker = (period: '5m' | '1W') => <PeriodPicker period={period} favorites={['1m', '5m', '15m', '1h', '4h', '1D', '1W']} onChange={vi.fn()} onFavorites={vi.fn()} fits={5} />;
    const { rerender } = render(picker('5m'));
    const shown = () => screen.getAllByRole('radio').map((each) => each.textContent);
    expect(shown()).toEqual(['1m', '5m', '15m', '1h', '4h']);
    rerender(picker('1W'));
    expect(shown()).toEqual(['1m', '5m', '15m', '1h', '1S']);
    expect(screen.getByRole('radio', { checked: true }).textContent).toBe('1S');
  });

  it('picks a period from the bar, pins one from the full list, and applies a period typed on the chart', () => {
    const onChange = vi.fn();
    const onFavorites = vi.fn();
    render(<PeriodPicker period="15m" favorites={['5m', '15m', '1D']} onChange={onChange} onFavorites={onFavorites} />);
    const bar = screen.getByRole('radiogroup', { name: 'Unité de temps' });
    expect(bar.querySelectorAll('[role="radio"]')).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('radio').find((r) => r.getAttribute('aria-checked') === 'false')!);
    expect(onChange).toHaveBeenCalledWith('5m');
    // The full list lives in a popover jsdom does not open: reached as hidden.
    fireEvent.click(screen.getByRole('button', { name: /^Épingler 1 heure/, hidden: true }));
    expect(onFavorites).toHaveBeenCalledWith(['5m', '15m', '1h', '1D']);
    fireEvent.click(screen.getByRole('button', { name: /^Retirer 15 minutes de la barre/, hidden: true }));
    expect(onFavorites).toHaveBeenLastCalledWith(['5m', '1D']);
    cleanup();

    const onTyped = vi.fn();
    const onClose = vi.fn();
    render(<PeriodPrompt typed="4" onChange={onTyped} onClose={onClose} />);
    const field = screen.getByLabelText('Unité de temps');
    fireEvent.change(field, { target: { value: '4h' } });
    expect(screen.getByText('4 heures')).toBeTruthy();
    fireEvent.change(field, { target: { value: '4x' } });
    expect(screen.getByText('Unité de temps non valable')).toBeTruthy();
    fireEvent.submit(field.closest('form')!);
    expect(onTyped).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '4h' } });
    fireEvent.submit(field.closest('form')!);
    expect(onTyped).toHaveBeenCalledWith('4h');
    expect(onClose).toHaveBeenCalled();
  });

  it("shows New York's time and the browser's own, each minute", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 13, 14, 30));
    render(<Clocks />);
    expect(screen.getByRole('timer', { name: 'Heure New York' }).textContent).toMatch(/09:30/);
    // Its sessions on its own clock, described for the pointer and the keyboard.
    const hk = screen.getByRole('timer', { name: 'Heure Hong Kong' }).parentElement!;
    const hours = document.getElementById(hk.getAttribute('aria-describedby')!)!;
    expect(hours.getAttribute('role')).toBe('tooltip');
    expect(hours.textContent).toBe('Bourse de Hong Kongpré-ouverture09:00 – 09:30matin09:30 – 12:00après-midi13:00 – 16:00enchère de clôture16:00 – 16:10');
    vi.setSystemTime(Date.UTC(2026, 10, 13, 14, 31));
    vi.advanceTimersByTime(1000);
  });

  it('writes each fiscal year: its start, flows, end, gain, the part not from trading, and its returns', () => {
    render(
      <FiscalYears
        currency="EUR"
        years={[
          { year: 2025, from: '2025-01-01', to: '2025-12-31', start: 10_000, end: 12_500, flows: 1_000, deposits: 1_500, withdrawals: -500, gain: 1_500, other: -40, simple: 0.136, twr: 0.14, irr: 0.13 },
          { year: 2024, from: '2024-11-05', to: '2024-12-31', start: 0, end: 10_000, flows: 10_000, deposits: 10_000, withdrawals: 0, gain: 0, other: 0, simple: null, twr: 0, irr: null },
        ]}
      />,
    );
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]!.textContent!.replace(/\s/g, ' ')).toMatch(/2025.*10 000 €.*\+1 500 €.*-500 €.*12 500 €.*\+1 500 €.*-40 €.*\+13,6 %.*\+14 %.*\+13 %/);
    // Dated in the browser's own language.
    expect(rows[2]!.textContent).toMatch(/ouvert le .*5/);
  });
});
