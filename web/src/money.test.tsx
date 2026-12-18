// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Money, SimulatedAmounts } from './Money.tsx';

const plain = (text: string | null) => (text ?? '').replace(/\s/g, ' ');

describe('Money', () => {
  afterEach(() => cleanup());

  it('marks a real amount for the incognito blur, a simulated one not', () => {
    render(
      <>
        <Money value={48_231} currency="EUR" />
        <SimulatedAmounts>
          <Money value={10_250} currency="EUR" />
        </SimulatedAmounts>
      </>,
    );
    expect(screen.getByText((_, el) => plain(el?.textContent ?? '') === '48 231 €' && el?.tagName === 'SPAN').className).toBe('money');
    expect(screen.getByText((_, el) => plain(el?.textContent ?? '') === '10 250 €' && el?.tagName === 'SPAN').className).toBe('');
  });
});
