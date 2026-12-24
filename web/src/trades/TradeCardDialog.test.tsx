// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TradeSummary } from '../../../shared/schemas.ts';
import type * as Snapshot from '../chart/snapshot.ts';
import type * as Card from './trade-card.ts';
import { TradeCardDialog } from './TradeCardDialog.tsx';

const drawn = vi.hoisted(() => ({ cards: [] as { figures: unknown; done: (blob: Blob | null) => void }[], copy: null as unknown as () => Promise<void>, saved: [] as string[] }));
vi.mock('./trade-card.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Card>()),
  drawCard: (figures: unknown) => new Promise((done) => drawn.cards.push({ figures, done })),
}));
vi.mock('../chart/snapshot.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Snapshot>()),
  copyImage: () => drawn.copy(),
  downloadImage: (_blob: Blob, name: string) => drawn.saved.push(name),
}));

const TRADE = {
  id: 't1', symbol: 'NVDA', currency: 'USD', side: 'LONG', openedAt: Date.parse('2026-12-14T15:00:00Z'), closedAt: Date.parse('2026-12-16T15:00:00Z'), qty: 10,
  entryPrice: 180, exitPrice: 190, pnl: 87.65, commissions: 2, r: 2, decision: null, review: null, setup: null, mistakes: [],
} as unknown as TradeSummary;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const finish = () => act(async () => drawn.cards.at(-1)!.done(new Blob(['png'], { type: 'image/png' })));

beforeEach(() => {
  drawn.cards.length = drawn.saved.length = 0;
  drawn.copy = async () => undefined;
  let made = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++made}`, revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a trade’s picture', () => {
  it('leaves the amount out until ticked, and is kept only once the preview shows what will go', async () => {
    render(<TradeCardDialog trade={TRADE} currency="EUR" onClose={() => undefined} />);
    expect((screen.getByLabelText('Show the result in EUR') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Show the R') as HTMLInputElement).checked).toBe(true);
    expect(button('Save').disabled).toBe(true);
    expect(drawn.cards[0]!.figures).toMatchObject({ amount: null, r: expect.any(String) });
    await finish();
    expect((screen.getByRole('img') as HTMLImageElement).src).toBe('blob:1');
    expect(button('Save').disabled).toBe(false);

    fireEvent.click(screen.getByLabelText('Show the result in EUR'));
    // The picture before is still on screen, without the amount: it cannot be kept as if it had it.
    expect(button('Save').disabled).toBe(true);
    expect(button('Copy').disabled).toBe(true);
    expect(drawn.cards[1]!.figures).toMatchObject({ amount: expect.stringContaining('88') });
    await finish();
    fireEvent.click(button('Save'));
    expect(drawn.saved).toEqual([expect.stringMatching(/NVDA.*\.png$/)]);
  });

  it('is copied, or says the browser refused; a trade without R offers none', async () => {
    const { rerender } = render(<TradeCardDialog trade={TRADE} currency="EUR" onClose={() => undefined} />);
    await finish();
    await act(async () => void fireEvent.click(button('Copy')));
    expect(screen.getByText('Picture copied: paste it in a message.')).toBeTruthy();
    drawn.copy = () => Promise.reject(new Error('rejected'));
    await act(async () => void fireEvent.click(button('Copy')));
    expect(screen.getByText('The browser refused the copy: save it instead.')).toBeTruthy();
    rerender(<TradeCardDialog trade={{ ...TRADE, r: null }} currency="EUR" onClose={() => undefined} />);
    expect(screen.getByLabelText('Show the R')).toMatchObject({ disabled: true, checked: false });
    // Another trade's words are not this one's.
    expect(screen.queryByText(/Copy refused/)).toBeNull();
  });
});
