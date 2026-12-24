import { z } from 'zod';

// The indicators an analysis must read and carry: those of the chart's indicator template named after its kind, with
// their settings, in the trader's templates kept with the chart preferences: "Elliott Wave" for an Elliott analysis,
// "Fundamentals" for a fundamental one ("Fonda" too, as older desks named it). None without such a template; the engine then still adds the
// Elliott Wave Oscillator on its own to an Elliott analysis.
const TEMPLATE_NAME = { elliott: /elliott/i, fundamental: /f[ou]nda/i } as const;
export type TemplateKind = keyof typeof TEMPLATE_NAME;
const Templates = z.object({
  templates: z.array(z.object({ name: z.string(), indicators: z.array(z.object({ name: z.string(), params: z.array(z.number()).optional() })) }).nullable().catch(null)).catch([]),
});

export type RequiredIndicator = { name: string; params?: number[] };

export function requiredIndicatorsOf(chartPrefs: unknown, kind: TemplateKind = 'elliott'): RequiredIndicator[] {
  const parsed = Templates.safeParse(chartPrefs);
  if (!parsed.success) return [];
  const template = parsed.data.templates.find((t) => t !== null && TEMPLATE_NAME[kind].test(t.name));
  return template ? template.indicators.map(({ name, params }) => (params && params.length > 0 ? { name, params } : { name })) : [];
}
