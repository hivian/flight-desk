// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './ui.tsx';

describe('Dialog', () => {
  afterEach(() => cleanup());

  it('moves by its bar, but a press on a button in the bar stays a click: the close button closes', () => {
    const capture = vi.fn();
    HTMLElement.prototype.setPointerCapture = capture;
    const onClose = vi.fn();
    render(
      <Dialog open label="Ordre" onClose={() => undefined} movable modal={false}>
        <div data-handle>
          Barre
          <button type="button" onClick={onClose}>
            Fermer
          </button>
        </div>
      </Dialog>,
    );
    const close = screen.getByRole('button', { name: 'Fermer', hidden: true });
    fireEvent.pointerDown(close, { button: 0, pointerId: 1 });
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByText('Barre'), { button: 0, pointerId: 1 });
    expect(capture).toHaveBeenCalledWith(1);
  });
});
