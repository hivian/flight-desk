export const sum = (values: readonly number[]) => values.reduce((total, v) => total + v, 0);
// Null for no value: an average of nothing is not zero.
export const mean = (values: readonly number[]) => (values.length ? sum(values) / values.length : null);
