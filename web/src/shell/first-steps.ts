import { z } from 'zod';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// The first steps of a new desk, ticked as they are done (a stock opened, a trade prepared, an order sent, the limits
// seen, an analysis asked), kept by the engine with the other preferences so that the guide shows once per desk, not
// once per browser. Hidden for good on its button, or once every step is done.
export const FIRST_STEPS = ['stock', 'plan', 'order', 'limits', 'hermes'] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];

const FirstSteps = z.object({ done: z.array(z.enum(FIRST_STEPS)).default([]), hidden: z.boolean().default(false) });
type FirstSteps = z.infer<typeof FirstSteps>;

export const FIRST_STEPS_KEY = 'flight-desk:first-steps';
const parse = (stored: unknown): FirstSteps => FirstSteps.safeParse(stored ?? {}).data ?? { done: [], hidden: false };
function load(): FirstSteps {
  try {
    return parse(JSON.parse(localStorage.getItem(FIRST_STEPS_KEY) ?? '{}'));
  } catch {
    return parse({});
  }
}

export type FirstStepsState = ReturnType<typeof useFirstSteps>;

export function useFirstSteps() {
  const [prefs, setPrefs] = useRemotePrefs<FirstSteps>('first-steps', FIRST_STEPS_KEY, load, parse);
  const done = new Set(prefs.done);
  return {
    done,
    hidden: prefs.hidden || FIRST_STEPS.every((step) => done.has(step)),
    mark: (step: FirstStep) => {
      if (!done.has(step)) setPrefs((current) => (current.done.includes(step) ? current : { ...current, done: [...current.done, step] }));
    },
    hide: () => setPrefs((current) => ({ ...current, hidden: true })),
    reset: () => setPrefs({ done: [], hidden: false }),
  };
}
