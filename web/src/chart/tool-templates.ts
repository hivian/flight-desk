import { z } from 'zod';
import { NAME_LENGTH } from '../../../shared/schemas.ts';
import { locale } from '../format.ts';
import { ElliottLook } from './elliott.ts';
import { FibStyle } from './fib.ts';

// TradingView's drawing templates: a tool's settings saved under a name, applied again from its settings. One list per
// tool: each Fibonacci tool its own, the Elliott waves one between them (they share their look).
const Name = z.string().trim().min(1).max(NAME_LENGTH);
export const ToolTemplate = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('retracement'), name: Name, style: FibStyle }),
  z.object({ tool: z.literal('extension'), name: Name, style: FibStyle }),
  z.object({ tool: z.literal('elliott'), name: Name, style: ElliottLook }),
]);
export type ToolTemplate = z.infer<typeof ToolTemplate>;
export type TemplateTool = ToolTemplate['tool'];
export type TemplateOf<T extends TemplateTool> = Extract<ToolTemplate, { tool: T }>;

// A damaged template is left out, never the others.
export const ToolTemplates = z
  .array(ToolTemplate.nullable().catch(null))
  .transform((list) => list.filter((template) => template !== null))
  .catch([]);

export const templatesOf = <T extends TemplateTool>(all: readonly ToolTemplate[], tool: T) => all.filter((template): template is TemplateOf<T> => template.tool === tool);

// Saved under a name the tool has already, it replaces that template.
export const withTemplate = (all: readonly ToolTemplate[], template: ToolTemplate) =>
  [...all.filter((t) => t.tool !== template.tool || t.name !== template.name), template].sort((a, b) => a.name.localeCompare(b.name, locale()));

export const withoutTemplate = (all: readonly ToolTemplate[], tool: TemplateTool, name: string) => all.filter((t) => t.tool !== tool || t.name !== name);
