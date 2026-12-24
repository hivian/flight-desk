// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ELLIOTT, type ElliottLook } from './elliott.ts';
import { ElliottSettings } from './ElliottSettings.tsx';
import { DEFAULT_FIB, type FibKind, type FibStyle } from './fib.ts';
import { FibSettings } from './FibSettings.tsx';
import { LineSettings } from './LineSettings.tsx';
import { DEFAULT_LINE, DEFAULT_RECT, DEFAULT_VWAP, type LineLook, type RectLook, type VwapLook } from './rect.ts';
import { RectSettings } from './RectSettings.tsx';
import type { ToolTemplate } from './tool-templates.ts';
import { VwapSettings } from './VwapSettings.tsx';

// Each box of settings as the chart holds it: the drawing's look, followed at each change.
function Held<S>({ start, onLook, children }: { start: S; onLook: (look: S) => void; children: (look: S, change: (look: S) => void) => ReactNode }) {
  const [look, setLook] = useState(start);
  return children(look, (next) => {
    setLook(next);
    onLook(next);
  });
}
const pick = (group: string, option: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: option }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const spies = () => ({ onCancel: vi.fn(), onDone: vi.fn(), onSaveDefault: vi.fn() });

afterEach(() => cleanup());

describe('the settings of a drawing', () => {
  it('of a line: its text, where along it and on which side; kept as the default, validated or cancelled', () => {
    const onLook = vi.fn<(look: LineLook) => void>();
    const on = spies();
    render(<Held start={DEFAULT_LINE} onLook={onLook}>{(look, change) => <LineSettings look={look} tool="segment" onChange={change} {...on} />}</Held>);
    fireEvent.change(screen.getByLabelText('Texte'), { target: { value: 'Cassure' } });
    pick('Position du texte', 'Droite');
    pick('Côté', 'En dessous');
    expect(onLook).toHaveBeenLastCalledWith({ text: 'Cassure', textAlign: 'right', textPosition: 'below' });
    press('Enregistrer par défaut');
    expect(on.onSaveDefault).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toMatch(/Style enregistré pour les prochains tracés/);
    press('Valider');
    expect([on.onDone.mock.calls.length, on.onCancel.mock.calls.length]).toEqual([1, 0]);
    press('Annuler');
    expect(on.onCancel).toHaveBeenCalledTimes(1);
  });

  it('of a rectangle: how far it runs, and its text in the box', () => {
    const onLook = vi.fn<(look: RectLook) => void>();
    const on = spies();
    render(<Held start={DEFAULT_RECT} onLook={onLook}>{(look, change) => <RectSettings look={look} tool="rect" onChange={change} {...on} />}</Held>);
    pick('Prolonger le rectangle', 'À droite');
    fireEvent.change(screen.getByLabelText('Texte'), { target: { value: 'Demande' } });
    pick('Position du texte', 'Gauche');
    pick('Hauteur', 'En haut');
    expect(onLook).toHaveBeenLastCalledWith({ extend: 'right', text: 'Demande', textAlign: 'left', textBaseline: 'top' });
    press('Valider');
    expect(on.onDone).toHaveBeenCalledTimes(1);
  });

  it('of an anchored VWAP: each band on its own', () => {
    const onLook = vi.fn<(look: VwapLook) => void>();
    const on = spies();
    render(<Held start={DEFAULT_VWAP} onLook={onLook}>{(look, change) => <VwapSettings look={look} tool={null} onChange={change} {...on} />}</Held>);
    fireEvent.click(screen.getByLabelText('±2σ'));
    fireEvent.click(screen.getByLabelText('±1σ'));
    expect(onLook).toHaveBeenLastCalledWith({ bands: [1, 2] });
    fireEvent.click(screen.getByLabelText('±2σ'));
    expect(onLook).toHaveBeenLastCalledWith({ bands: [1] });
    // A drawing with no tool of its own has no default to keep.
    expect(screen.queryByRole('button', { name: 'Enregistrer par défaut' })).toBeNull();
  });

  it('of an Elliott wave: its degree, colour, width and path, a template kept and applied', () => {
    const onLook = vi.fn<(look: ElliottLook) => void>();
    const onTemplates = vi.fn();
    const on = spies();
    const saved: ToolTemplate = { tool: 'elliott', name: 'Primaire', style: { ...DEFAULT_ELLIOTT, degree: 'primary', width: 3 } };
    render(
      <Held start={DEFAULT_ELLIOTT} onLook={onLook}>
        {(look, change) => <ElliottSettings look={look} tool="elliottImpulse" onChange={change} templates={[saved]} onTemplates={onTemplates} {...on} />}
      </Held>,
    );
    fireEvent.change(screen.getByLabelText('Degré'), { target: { value: 'minor' } });
    pick('Épaisseur de la ligne', '2');
    fireEvent.click(screen.getByLabelText('Tracer la ligne entre les sommets'));
    fireEvent.click(screen.getByRole('radio', { name: 'jaune', hidden: true }));
    expect(onLook).toHaveBeenLastCalledWith({ degree: 'minor', width: 2, line: false, color: 'series-2' });
    fireEvent.click(screen.getByRole('button', { name: 'Primaire', hidden: true }));
    expect(onLook).toHaveBeenLastCalledWith(saved.style);
    fireEvent.click(screen.getByRole('button', { name: 'Valeurs par défaut', hidden: true }));
    expect(onLook).toHaveBeenLastCalledWith(DEFAULT_ELLIOTT);
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer le modèle Primaire', hidden: true }));
    expect(onTemplates).toHaveBeenLastCalledWith([]);
    press('Valider');
    expect(on.onDone).toHaveBeenCalledTimes(1);
  });
});

describe('the settings of the Fibonacci tools', () => {
  type Settings = Record<FibKind, FibStyle>;
  const setUp = () => {
    const onLook = vi.fn<(settings: Settings) => void>();
    const onClose = vi.fn();
    const onTemplates = vi.fn();
    render(
      <Held<Settings> start={DEFAULT_FIB} onLook={onLook}>
        {(settings, change) => (
          <FibSettings kind="retracement" settings={settings} onChange={(kind, style) => change({ ...settings, [kind]: style })} templates={[]} onTemplates={onTemplates} onClose={onClose} />
        )}
      </Held>,
    );
    return { onClose, last: () => onLook.mock.lastCall![0] };
  };

  it('change a level: shown or not, its ratio typed with a comma, its colour; a ratio half typed changes nothing', () => {
    const { last } = setUp();
    fireEvent.click(screen.getByLabelText('Afficher le niveau 2,618'));
    expect(last().retracement.levels[8]).toMatchObject({ value: 2.618, visible: true });
    const ratio = screen.getByLabelText('Ratio du niveau 6') as HTMLInputElement;
    fireEvent.change(ratio, { target: { value: '0,65' } });
    expect(last().retracement.levels[5]!.value).toBe(0.65);
    fireEvent.change(ratio, { target: { value: '' } });
    expect(ratio.value).toBe('');
    expect(last().retracement.levels[5]!.value).toBe(0.65);
    fireEvent.change(screen.getByLabelText('Couleur du niveau 0 : autre couleur'), { target: { value: '#112233' } });
    expect(last().retracement.levels[0]!.color).toBe('#112233');
    // The other tool's settings are its own.
    expect(last().extension).toEqual(DEFAULT_FIB.extension);
  });

  it('change the bands, labels, width and reach, and put back what they were on cancelling', () => {
    const { last, onClose } = setUp();
    for (const label of ['Fond entre les niveaux', 'Ratios', 'Prix']) fireEvent.click(screen.getByLabelText(label));
    pick('Prolonger les lignes', 'Des deux côtés');
    pick('Épaisseur des lignes', '1,5');
    expect(last().retracement).toMatchObject({ fill: false, ratios: false, prices: false, extend: 'both', width: 1.5 });
    press('Annuler');
    expect(last().retracement).toEqual(DEFAULT_FIB.retracement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
