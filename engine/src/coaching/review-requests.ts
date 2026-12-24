import type { ObservationWindow } from '../../../shared/schemas.ts';
import type { Alert } from '../monitor/alerts.ts';
import { deskTimeZone } from '../../../shared/time.ts';
import { LOCALE, t } from '../../../shared/text.ts';

// The requests of verdicts the engine sent each trade before it stopped, kept in the alerts' log: not alerts, left out of
// their listing.
export const REVIEW_KEY_PREFIX = 'review:';


// Once the month of observation is over, Hermes is asked once for its assessment: what the habits show, psychological
// and technical, and the rules and limits it would set. The trader reads it in the desk and decides.
export const OBSERVATION_KEY_PREFIX = 'observation:';
const dayFormat = () => new Intl.DateTimeFormat(LOCALE, { timeZone: deskTimeZone, dateStyle: 'long' });
export const observationRequest = (window: ObservationWindow): Alert => ({
  key: `${OBSERVATION_KEY_PREFIX}${window.since}`,
  message: [
    t('Observation period over, from {since} to {until}: no limit blocked an order, each was measured.', { since: dayFormat().format(window.since), until: dayFormat().format(window.until) }),
    'Read get_observation_report (including the limits changed during the period and their reasons), then list_trades over the period.',
    'Write your review with record_coaching_note (kind review): a psychological view (impulsiveness, position sizes, stops respected, runs after a loss, limits raised along the way) and a technical one (exits, R), citing the trades.',
    'End with the limits you would set (risk per trade, day loss, trades per day, open risk) with their value, and propose the process rules that follow with propose_rule.',
  ].join(' '),
});
