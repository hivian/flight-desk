// The regression channel (TradingView's regression trend): the closes between its two points fitted by least squares,
// the fit line through them, and its parallels a number of standard deviations of the residuals away.
export const REGRESSION_TOOL = 'regressionChannel';
export const REGRESSION_DEVIATIONS = 2;

export type RegressionFit = {
  // The fit as y = intercept + slope × i, i the bar's rank from the first one.
  slope: number;
  intercept: number;
  // The residuals' standard deviation, the channel's half width per deviation.
  stdDev: number;
  // How much of the closes' variance the fit explains, 0 to 1.
  r2: number;
};

// Null with fewer than two closes.
export function regressionFit(closes: readonly number[]): RegressionFit | null {
  const n = closes.length;
  if (n < 2) return null;
  const meanX = (n - 1) / 2;
  const meanY = closes.reduce((sum, y) => sum + y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  closes.forEach((y, i) => {
    sxx += (i - meanX) ** 2;
    sxy += (i - meanX) * (y - meanY);
    syy += (y - meanY) ** 2;
  });
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const residuals = closes.reduce((sum, y, i) => sum + (y - intercept - slope * i) ** 2, 0);
  return { slope, intercept, stdDev: Math.sqrt(residuals / n), r2: syy === 0 ? 1 : 1 - residuals / syy };
}

// The fit's price at a bar's rank, offset by `deviations` standard deviations.
export const fitPrice = (fit: RegressionFit, i: number, deviations = 0): number => fit.intercept + fit.slope * i + deviations * fit.stdDev;
