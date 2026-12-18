// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ELLIOTT } from './elliott.ts';
import { DEFAULT_FIB } from './fib.ts';
import { templatesOf, ToolTemplates, withoutTemplate, withTemplate, type ToolTemplate } from './tool-templates.ts';
import { ToolTemplateMenu } from './ToolTemplateMenu.tsx';

const primary: ToolTemplate = { tool: 'elliott', name: 'Primaire bleu', style: { ...DEFAULT_ELLIOTT, degree: 'primary', color: '#2962ff' } };
const golden: ToolTemplate = { tool: 'retracement', name: 'Primaire bleu', style: { ...DEFAULT_FIB.retracement, extend: 'right' } };

describe('tool templates', () => {
  afterEach(() => cleanup());

  it('keeps one list per tool, a name taken replacing that template, and none of what is not one', () => {
    const all = withTemplate([primary], golden);
    expect(templatesOf(all, 'elliott')).toEqual([primary]);
    expect(templatesOf(all, 'retracement')).toEqual([golden]);
    expect(templatesOf(all, 'extension')).toEqual([]);
    const thicker = { ...primary, style: { ...primary.style, width: 3 } };
    expect(templatesOf(withTemplate(all, thicker), 'elliott')).toEqual([thicker]);
    expect(withoutTemplate(all, 'elliott', 'Primaire bleu')).toEqual([golden]);
    expect(ToolTemplates.parse([primary, { tool: 'elliott', name: 'x', style: { degree: 'tiny' } }, 'nope'])).toEqual([primary]);
    expect(ToolTemplates.parse('nope')).toEqual([]);
  });

  it('saves the settings under a name, applies a template or the defaults, and removes one', () => {
    const onApply = vi.fn();
    const onDefault = vi.fn();
    const onSave = vi.fn();
    const onRemove = vi.fn();
    render(<ToolTemplateMenu templates={templatesOf([primary], 'elliott')} onApply={onApply} onDefault={onDefault} onSave={onSave} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: 'Primaire bleu', hidden: true }));
    expect(onApply).toHaveBeenCalledWith(primary.style);
    fireEvent.click(screen.getByRole('button', { name: 'Valeurs par défaut', hidden: true }));
    expect(onDefault).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Supprimer le modèle Primaire bleu', hidden: true }));
    expect(onRemove).toHaveBeenCalledWith('Primaire bleu');
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer sous…', hidden: true }));
    const field = screen.getByPlaceholderText('Fibo court terme, vagues primaires…');
    // The templates saved are offered: one picked again replaces it, under its own spelling.
    fireEvent.change(field, { target: { value: 'primaire BLEU' } });
    expect(screen.getByText('Remplace « Primaire bleu ».', { hidden: true } as never)).toBeTruthy();
    fireEvent.submit(field.closest('form')!);
    expect(onSave).toHaveBeenCalledWith('Primaire bleu');
  });
});
