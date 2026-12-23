// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SendBar } from './TicketSections.tsx';
import type { OrderSubmission } from './use-order-submission.ts';

const SHOWN_PX = 300;
let resized = () => {};
const phoneIs = (phone: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: !phone, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

beforeEach(() => {
  phoneIs(true);
  vi.stubGlobal('ResizeObserver', class {
    constructor(changed: () => void) { resized = changed; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The order's window, `holds` px of order in the 300 it shows; closed, it has no height.
const open = (holds: number) => {
  const size = { shown: SHOWN_PX, holds };
  const submission = { status: { kind: 'idle' }, busy: false } as unknown as OrderSubmission;
  const onReview = vi.fn();
  const measured = (pane: HTMLElement | null) => {
    if (!pane) return;
    Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => size.shown });
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => size.holds });
  };
  render(
    <div data-testid="pane" data-read-through ref={measured}>
      <SendBar blocker={null} ready="Ferme 30 des 30 actions." label="Vendre 30 AIR" mode="paper" submission={submission} onReview={onReview} />
    </div>,
  );
  const pane = screen.getByTestId('pane');
  return {
    onReview,
    send: () => screen.getByRole<HTMLButtonElement>('button', { name: /^Vendre 30 AIR/ }),
    scrollTo: (top: number) => {
      pane.scrollTop = top;
      fireEvent.scroll(pane);
    },
    resize: (next: Partial<typeof size>) => act(() => {
      Object.assign(size, next);
      resized();
    }),
  };
};

it('holds the send button on a phone until the order was scrolled to its end, and says so', () => {
  const { send, scrollTo, onReview } = open(700);
  expect(send().disabled).toBe(true);
  expect(send().textContent).toContain('Fais défiler jusqu’en bas');
  scrollTo(200);
  fireEvent.click(send());
  expect(onReview).not.toHaveBeenCalled();
  scrollTo(400);
  expect(send().textContent).toBe('Vendre 30 AIR');
  // Back up to change the price: it was read.
  scrollTo(0);
  fireEvent.click(send());
  expect(onReview).toHaveBeenCalledTimes(1);
});

it('asks for it again once the window was closed', () => {
  const { send, scrollTo, resize } = open(700);
  scrollTo(400);
  resize({ shown: 0 });
  resize({ shown: SHOWN_PX });
  expect(send().disabled).toBe(true);
  scrollTo(400);
  expect(send().disabled).toBe(false);
});

it('asks nothing of an order seen whole: short, or its window pulled open', () => {
  expect(open(SHOWN_PX).send().disabled).toBe(false);
  cleanup();
  const { send, resize } = open(700);
  resize({ shown: 700 });
  expect(send().disabled).toBe(false);
  // Given back to the chart: it was seen.
  resize({ shown: SHOWN_PX });
  expect(send().disabled).toBe(false);
});

it('asks nothing on the desk', () => {
  phoneIs(false);
  expect(open(700).send().disabled).toBe(false);
});
