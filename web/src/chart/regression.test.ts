import { describe, expect, it } from 'vitest';
import { fitPrice, regressionFit } from './regression.ts';

describe('the regression channel', () => {
  it('fits a straight series exactly, with no width', () => {
    const fit = regressionFit([10, 12, 14, 16, 18])!;
    expect(fit.slope).toBeCloseTo(2);
    expect(fit.intercept).toBeCloseTo(10);
    expect(fit.stdDev).toBeCloseTo(0);
    expect(fit.r2).toBeCloseTo(1);
    expect(fitPrice(fit, 4)).toBeCloseTo(18);
  });

  it('fits by least squares and widens the channel by the residuals', () => {
    // Ranks 0 to 3, closes 0, 4, 2, 6: the least squares fit is y = 0,6 + 1,6 × rank.
    const fit = regressionFit([0, 4, 2, 6])!;
    expect(fit.slope).toBeCloseTo(1.6);
    expect(fit.intercept).toBeCloseTo(0.6);
    // Residuals −0,6, 1,8, −1,8, 0,6: their squares sum to 7,2 over a total variance of 20.
    expect(fit.stdDev).toBeCloseTo(Math.sqrt(1.8));
    expect(fit.r2).toBeCloseTo(0.64);
    expect(fitPrice(fit, 0, 2) - fitPrice(fit, 0)).toBeCloseTo(2 * fit.stdDev);
    expect(regressionFit([5])).toBeNull();
    expect(regressionFit([5, 5, 5])!.r2).toBe(1);
  });
});
