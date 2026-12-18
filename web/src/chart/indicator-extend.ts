import type { Period } from '../../../shared/schemas.ts';

// What the desk hands each indicator it draws itself, in klinecharts' extendData: the stock and its period (the ADR
// reads daily bars on an intraday chart), the colours as drawn, the lines unticked, whether folded to its legend, and
// the levels of an oscillator. `hidden` is a string: klinecharts merges the new extendData into the old, and an
// emptied array would keep its items.
export type IndicatorExtend = {
  symbol: string;
  period: Period;
  colors: string[];
  hidden: string;
  collapsed: boolean;
  // The stock a comparative strength is read against.
  benchmark?: string;
  levels?: { value: number; color: string; visible: boolean }[];
};

export const hiddenText = (lines: readonly number[]) => lines.join();
// Set by the desk at the indicator's creation, before klinecharts draws it.
export const readExtend = (indicator: { extendData?: unknown }) => indicator.extendData as IndicatorExtend;
export const isLineHidden = ({ hidden }: Pick<IndicatorExtend, 'hidden'>, line: number) => hidden.split(',').includes(String(line));
