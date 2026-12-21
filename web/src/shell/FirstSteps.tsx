import { msg, t } from '../../../shared/i18n.ts';
import type { AccountChoice } from '../../../shared/schemas.ts';
import { FIRST_STEPS, type FirstStep, type FirstStepsState } from './first-steps.ts';

type Props = {
  steps: FirstStepsState;
  account: AccountChoice | null;
  // The step's shortcut, where the desk can take the trader to it.
  actions: Partial<Record<FirstStep, () => void>>;
};

const STEPS: Record<FirstStep, { title: string; hint: string; go?: string }> = {
  stock: { title: msg('Ouvre une valeur'), hint: msg('Tape un ticker, un nom ou un ISIN sur le graphique.') },
  plan: {
    title: msg('Prépare un trade'),
    hint: msg('Place l’entrée, le stop et l’objectif sur le graphique : la quantité suit le risque choisi.'),
    go: msg('Ouvrir le ticket'),
  },
  order: { title: msg('Envoie un premier ordre'), hint: msg('Le récapitulatif mesure le risque avant l’envoi, et chaque ordre entre au journal.') },
  limits: {
    title: msg('Fixe tes limites'),
    hint: msg('Risque par trade, perte du jour, nombre de trades : le poste te prévient avant de les dépasser.'),
    go: msg('Voir les limites'),
  },
  hermes: {
    title: msg('Demande une analyse à Hermes'),
    hint: msg('Facultatif : l’assistant IA lit le graphique comme tu le vois. Réglages › Hermes dit comment le relier.'),
    go: msg('Ouvrir Hermes'),
  },
};

const ACCOUNT_LINE: Record<AccountChoice, string> = {
  sim: msg('Tu es en Simulation : les vrais cours d’Alpaca, différés de 15 min, des exécutions simulées, rien ne part chez IBKR.'),
  paper: msg('Compte Paper d’IBKR : de vrais ordres, sur de l’argent fictif.'),
  live: msg('Compte réel : chaque ordre engage ton argent. Fais tes premiers pas en Simulation ou en Paper.'),
};

// The guide of a new desk, over the chart's bottom left: five steps ticked as they are done, hidden for good on its
// button or once all are done (Settings brings it back).
export function FirstSteps({ steps, account, actions }: Props) {
  if (steps.hidden) return null;
  const count = FIRST_STEPS.filter((step) => steps.done.has(step)).length;
  return (
    <section aria-label={t('Premiers pas')} className="absolute bottom-12 left-14 z-20 w-80 max-w-[calc(100%-4rem)] rounded-window border border-rule bg-panel p-3 text-2xs text-ink shadow-pop">
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-bold">
          {t('Premiers pas')} <span className="font-normal text-muted">{t('{done} sur {total}', { done: count, total: FIRST_STEPS.length })}</span>
        </h2>
        <button type="button" onClick={steps.hide} className="text-muted hover:text-ink">
          {t('Masquer')}
        </button>
      </header>
      {account && <p className="mt-1 text-ink-2">{t(ACCOUNT_LINE[account])}</p>}
      <ol className="mt-2 grid gap-2">
        {FIRST_STEPS.map((step) => {
          const done = steps.done.has(step);
          const { title, hint, go } = STEPS[step];
          const action = actions[step];
          return (
            <li key={step} className="flex gap-2">
              <span aria-hidden="true" className={`mt-px grid size-4 shrink-0 place-items-center rounded-full border ${done ? 'border-set bg-set text-on-set' : 'border-rule-strong'}`}>
                {done ? '✓' : ''}
              </span>
              <div className={done ? 'text-muted line-through' : ''}>
                <p className="font-bold">
                  {t(title)}
                  <span className="sr-only">{done ? ` (${t('fait')})` : ''}</span>
                </p>
                {!done && <p className="text-ink-2">{t(hint)}</p>}
                {!done && go && action && (
                  <button type="button" onClick={action} className="mt-1 rounded-control border border-rule px-2 py-0.5 hover:border-set">
                    {t(go)}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
