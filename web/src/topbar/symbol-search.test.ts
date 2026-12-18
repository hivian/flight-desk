import { describe, expect, it } from 'vitest';
import { rank } from './SymbolSearch.tsx';

describe('search ranking', () => {
  it('puts the exact ticker first, a cash index by its ticker among them, then the tickers starting with the query', () => {
    const order = ['SPXL', 'SPX.IND', 'SPX', 'SPXS'].sort((a, b) => rank('SPX', a) - rank('SPX', b));
    expect(order.slice(0, 2).sort()).toEqual(['SPX', 'SPX.IND']);
    expect(rank('SPX', 'ES1!')).toBe(2);
  });
});
