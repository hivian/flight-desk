export const sum = (values: readonly number[]) => values.reduce((total, v) => total + v, 0);
// The middle value, the mean of the two middle ones for an even count; 0 for none.
export const median = (values: readonly number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
// Null for no value: an average of nothing is not zero.
export const mean = (values: readonly number[]) => (values.length ? sum(values) / values.length : null);
