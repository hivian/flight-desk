// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Drawing, DrawingSet } from '../../../shared/schemas.ts';
import { ObjectsPanel } from './ObjectsPanel.tsx';

const tickOf = () => 0.01;
const level: Drawing = { id: 'a1', symbol: 'AIR', tool: 'horizontalStraightLine', points: [{ timestamp: 1, value: 152.4 }], text: null };
const zone: Drawing = { id: 'b2', symbol: 'AIR', tool: 'rect', points: [{ timestamp: 1, value: 150 }, { timestamp: 2, value: 155 }], text: null, name: 'Zone de sales', hidden: true, locked: true };
const set: DrawingSet = { id: 's1', name: 'My levels', symbol: 'TTE', count: 3, lastPrice: 60, savedAt: Date.UTC(2026, 10, 20, 10) };

function renderPanel(overrides: Partial<Parameters<typeof ObjectsPanel>[0]> = {}) {
  const props = {
    hidden: false,
    symbol: 'AIR',
    tickOf,
    lastPrice: 150,
    drawings: [level, zone],
    hermesIds: new Set(['a1']),
    onHide: vi.fn(),
    onLock: vi.fn(),
    onDash: vi.fn(),
    onRename: vi.fn(),
    onRemove: vi.fn(),
    onFocus: vi.fn(),
    sets: [set],
    setsError: null,
    onSaveSet: vi.fn(() => Promise.resolve()),
    onApplySet: vi.fn(() => Promise.resolve()),
    onRemoveSet: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
  render(<ObjectsPanel {...props} />);
  return props;
}

describe('the object tree', () => {
  afterEach(cleanup);

  it('shows each drawing’s line and turns it plain, dashed or dotted on a click', () => {
    const props = renderPanel({ drawings: [{ ...level, dash: 'dashed' }, zone] });
    fireEvent.click(screen.getByRole('button', { name: 'Line: dashed, click for dotted' }));
    expect(props.onDash).toHaveBeenCalledWith(level.id, 'dotted');
    fireEvent.click(screen.getByRole('button', { name: 'Line: solid, click for dashed' }));
    expect(props.onDash).toHaveBeenCalledWith(zone.id, 'dashed');
  });

  it('lists each drawing by its name or its tool, says which Hermes drew, and hides, locks, renames or removes one', () => {
    const props = renderPanel();
    expect(screen.getByText('Horizontal line')).toBeTruthy();
    expect(screen.getByText(/152\.40 · Hermes/)).toBeTruthy();
    expect(screen.getByText('Zone de sales')).toBeTruthy();
    // The level is shown and free: its buttons offer to hide and lock it. The zone, hidden and locked, the opposite.
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide' })[0]!);
    expect(props.onHide).toHaveBeenCalledWith('a1', true);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(props.onHide).toHaveBeenCalledWith('b2', false);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(props.onLock).toHaveBeenCalledWith('b2', false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]!);
    expect(props.onRemove).toHaveBeenCalledWith('a1');
    fireEvent.click(screen.getByText('Horizontal line'));
    expect(props.onFocus).toHaveBeenCalledWith('a1');
    // Renamed through the dialog.
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]!);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Support of the day' } });
    fireEvent.submit(screen.getByRole('textbox').closest('form')!);
    expect(props.onRename).toHaveBeenCalledWith('a1', 'Support of the day');
  });

  it('lists the sets of the stock on screen only, and saves the drawings on screen under a name', async () => {
    const props = renderPanel();
    // The set saved on TTE stays with TTE: nothing to apply here.
    expect(screen.queryByText('My levels')).toBeNull();
    expect(screen.getByText('No set saved.')).toBeTruthy();
    // The name field offers the names saved already: a combobox to the browser.
    fireEvent.click(screen.getByRole('button', { name: 'Save those on AIR…' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'AIR levels' } });
    fireEvent.submit(screen.getByRole('combobox').closest('form')!);
    expect(props.onSaveSet).toHaveBeenCalledWith('AIR levels');
  });

  it('applies a set of the stock on screen as it was, with no question', () => {
    const props = renderPanel({ sets: [{ ...set, symbol: 'AIR' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(props.onApplySet).toHaveBeenCalledWith({ ...set, symbol: 'AIR' }, 1);
  });
});
