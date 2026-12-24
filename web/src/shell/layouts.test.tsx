// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseLayouts, type Layout } from './layouts.ts';
import { LayoutMenu } from '../topbar/LayoutMenu.tsx';

const swing: Layout = { name: 'Swing', chart: { period: '1D', indicators: [{ name: 'MA' }, { name: 'RSI' }] }, page: { aside: 'watchlist', asideWidth: 360, watchlist: null, symbol: 'AIR' } };

describe('layouts', () => {
  afterEach(() => cleanup());

  it('keeps the layouts once by name, in order, and none of what is not one', () => {
    const scalp = { ...swing, name: 'Scalping' };
    expect(parseLayouts([swing, scalp, { ...swing, chart: {} }]).map((l) => l.name)).toEqual(['Scalping', 'Swing']);
    expect(parseLayouts([{ name: 'x' }])).toEqual([]);
    expect(parseLayouts('nope')).toEqual([]);
  });

  it('lists each layout with what it holds, applies one, removes one, and names a new one', () => {
    const onSave = vi.fn();
    const onApply = vi.fn();
    const onRemove = vi.fn();
    render(<LayoutMenu layouts={[swing]} onSave={onSave} onApply={onApply} onRemove={onRemove} />);
    expect(screen.getByText('AIR · 1D · 2 indicators', { hidden: true } as never)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Swing/, hidden: true }));
    expect(onApply).toHaveBeenCalledWith(swing);
    fireEvent.click(screen.getByRole('button', { name: 'Delete layout Swing', hidden: true }));
    expect(onRemove).toHaveBeenCalledWith('Swing');
    fireEvent.click(screen.getByRole('button', { name: 'Save layout…', hidden: true }));
    const field = screen.getByPlaceholderText('Scalping, swing, evening review…');
    // The layouts saved are offered under the field.
    expect([...document.querySelectorAll(`#${CSS.escape(field.getAttribute('list')!)} option`)].map((o) => o.getAttribute('value'))).toEqual(['Swing']);
    fireEvent.change(field, { target: { value: 'Evening review' } });
    expect(screen.getByRole('button', { name: 'Save', hidden: true })).toBeTruthy();
    fireEvent.submit(field.closest('form')!);
    expect(onSave).toHaveBeenCalledWith('Evening review');
  });

  it('says that a name already saved is replaced, whatever its case, and saves it under its own spelling', () => {
    const onSave = vi.fn();
    render(<LayoutMenu layouts={[swing]} onSave={onSave} onApply={() => undefined} onRemove={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save layout…', hidden: true }));
    const field = screen.getByPlaceholderText('Scalping, swing, evening review…');
    fireEvent.change(field, { target: { value: 'swing ' } });
    expect(screen.getByText('Replaces “Swing”.', { hidden: true } as never)).toBeTruthy();
    fireEvent.submit(field.closest('form')!);
    expect(onSave).toHaveBeenCalledWith('Swing');
  });
});
