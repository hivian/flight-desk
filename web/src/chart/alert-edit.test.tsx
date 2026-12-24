// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PriceAlert } from '../../../shared/schemas.ts';
import { tickRule } from '../../../shared/risk.ts';
import { AlertEdit } from './AlertEdit.tsx';

const tickOf = tickRule({ minTick: 0.02, tickBands: [] } as never);
const ALERT: PriceAlert = { id: 'a1', symbol: 'AIR', currency: 'EUR', price: 155, direction: 'above', note: null, repeat: false, closeUnit: null, createdAt: 1, triggeredAt: null, triggeredPrice: null };

afterEach(cleanup);

describe('the price alert window', () => {
  it('offers a touch or the close of a unit, and saves the one chosen', () => {
    const onSave = vi.fn();
    render(<AlertEdit alert={ALERT} tickOf={tickOf} onSave={onSave} onRemove={() => undefined} onClose={() => undefined} />);
    const condition = screen.getByLabelText<HTMLSelectElement>('Condition');
    expect(condition.value).toBe('');
    expect([...condition.options].map((option) => option.text)).toEqual(['On crossing', 'On the 5 min close', 'On the 15 min close', 'On the 30 min close', 'On the 1 h close', 'On the 2 h close', 'On the 4 h close', 'On the 1 day close']);
    fireEvent.click(screen.getByLabelText('Every crossing'));
    expect(screen.getByText('At most once every 15 min.')).toBeTruthy();
    // On a close, one crossing a bar at most: no pause to say.
    fireEvent.change(condition, { target: { value: '1h' } });
    expect(screen.queryByText('At most once every 15 min.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(155, { note: '', repeat: true, closeUnit: '1h' });
  });

  it('opens on the unit an alert waits for, and goes back to a touch', () => {
    const onSave = vi.fn();
    render(<AlertEdit alert={{ ...ALERT, closeUnit: '1D' }} tickOf={tickOf} onSave={onSave} onRemove={() => undefined} onClose={() => undefined} />);
    const condition = screen.getByLabelText<HTMLSelectElement>('Condition');
    expect(condition.value).toBe('1D');
    fireEvent.change(condition, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(155, { note: '', repeat: false, closeUnit: null });
  });
});
