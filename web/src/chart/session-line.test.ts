import { describe, expect, it } from 'vitest';
import type { Quote } from '../../../shared/schemas.ts';
import { sessionLine } from './session-line.ts';

const quote = (session: Quote['session']): Quote => ({ symbol: 'AAPL', last: 356.6, previousClose: 354.88, session });

describe('session line', () => {
  it('draws the trade outside the bars shown', () => {
    expect(sessionLine(quote('pre'), 'regular')).toEqual({ price: 356.6, session: 'pre' });
    expect(sessionLine(quote('post'), 'regular')).toEqual({ price: 356.6, session: 'post' });
    expect(sessionLine(quote('overnight'), 'regular')).toEqual({ price: 356.6, session: 'overnight' });
  });

  it('draws nothing when the bars carry the trade', () => {
    expect(sessionLine(quote('regular'), 'regular')).toBeNull();
    expect(sessionLine(quote('pre'), 'extended')).toBeNull();
    expect(sessionLine(quote('post'), 'extended')).toBeNull();
    expect(sessionLine(quote('overnight'), 'extended')).toBeNull();
    expect(sessionLine(null, 'regular')).toBeNull();
  });
});
