import type { ObservationWindow } from '../../../shared/schemas.ts';
import type { Alert } from '../monitor/alerts.ts';
import { PARIS_TIME_ZONE } from '../../../shared/time.ts';
import { locale, t } from '../../../shared/i18n.ts';

// The requests of verdicts the engine sent each trade before it stopped, kept in the alerts' log: not alerts, left out of
// their listing.
export const REVIEW_KEY_PREFIX = 'review:';


// Once the month of observation is over, Hermes is asked once for its assessment: what the habits show, psychological
// and technical, and the rules and limits it would set. The trader reads it in the desk and decides.
export const OBSERVATION_KEY_PREFIX = 'observation:';
const dayFormat = () => new Intl.DateTimeFormat(locale(), { timeZone: PARIS_TIME_ZONE, dateStyle: 'long' });
export const observationRequest = (window: ObservationWindow): Alert => ({
  key: `${OBSERVATION_KEY_PREFIX}${window.since}`,
  message: [
    t("Période d'observation terminée, du {since} au {until} : aucune limite n'a bloqué d'ordre, chacune a été mesurée.", { since: dayFormat().format(window.since), until: dayFormat().format(window.until) }),
    t('Lis get_observation_report (dont les limites changées pendant la période et leurs motifs), puis list_trades sur la période.'),
    t("Écris ton bilan avec record_coaching_note (kind note) : un avis psychologique (impulsivité, taille des positions, respect des stops, enchaînements après une perte, limites relevées en cours de route) et technique (sorties, R), en citant les trades."),
    t('Termine par les limites que tu fixerais (risque par trade, perte du jour, trades par jour, risque ouvert) avec leur valeur, et propose les règles de process qui en découlent avec propose_rule.'),
  ].join(' '),
});
