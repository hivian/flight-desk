import { useRef, useState } from 'react';
import { API } from '../../../shared/api.ts';
import type { SessionState } from '../../../shared/schemas.ts';
import { useNotificationPrefs } from './notification-prefs.ts';
import { useHermesPrefs } from './hermes-prefs.ts';
import { useFirstSteps } from '../shell/first-steps.ts';
import { closeSession, errorText } from '../api.ts';
import { LANGUAGES, msg, t, translated, type Language } from '../../../shared/i18n.ts';
import { setLanguageChoice, useLanguage } from '../language.ts';
import { setThemeChoice, THEME_CHOICES, useThemeChoice, type ThemeChoice } from '../theme.ts';
import { Block } from '../analysis/performance-pieces.tsx';
import { AnchorNav } from '../shell/anchor-nav.tsx';
import { Segmented, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { DataSourcesForm } from './DataSourcesForm.tsx';
import { FlexSettingsForm } from './FlexSettingsForm.tsx';
import { DATA_SETTINGS_BLOCK } from '../shell/open-settings.ts';
import { HermesSettingsForm, useHermesSettings } from './HermesSettingsForm.tsx';
import { MailForm } from './MailForm.tsx';
import { HermesKeysCards, IbkrLoginCard, useStack } from './StackForms.tsx';
import { MANTRA_READ_KEY, exampleMantra, useMantra } from '../shell/mantra.ts';
import { VOICE_KEY } from '../voice/use-voice.ts';

const themeOptions = () => (Object.keys(THEME_CHOICES) as ThemeChoice[]).map((value) => ({ value, label: THEME_CHOICES[value] }));
// Each language in its own name: the one to come back to reads whatever is shown.
const LANGUAGE_NAMES: Record<Language, string> = { fr: 'Français', en: 'English' };
const LANGUAGE_OPTIONS = LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }));

// The page's blocks, in order, each reached from the row of anchors; within them, each setting in a frame of its own.
// In the order of a desk set up: itself, its broker, its AI, what it tells, the optional sources.
const BLOCKS = translated([
  { id: 'settings-desk', label: msg('Le poste') },
  { id: 'settings-ibkr', label: msg('Compte IBKR') },
  { id: 'settings-hermes', label: msg('Hermes') },
  { id: 'settings-notifications', label: msg('Notifications') },
  { id: DATA_SETTINGS_BLOCK, label: msg('Données') },
]);

export function SettingsView() {
  const theme = useThemeChoice();
  const language = useLanguage();
  const stack = useStack();
  const hermes = useHermesSettings();
  const scroller = useRef<HTMLDivElement>(null);
  return (
    <div ref={scroller} className="min-h-0 overflow-auto px-4 pb-6 desk:px-8">
      <div className="mx-auto grid max-w-4xl pt-5">
        <ViewHeader title={t('Réglages')}>{t('Le poste et ce navigateur, la liaison avec Hermes, les sources de données, et l’historique du compte chez IBKR.')}</ViewHeader>
        <AnchorNav anchors={BLOCKS} scroller={scroller} />
        <div className="grid divide-y divide-rule-strong">
          <Block id="settings-desk" title={t('Le poste')} lead={t('Son apparence, sa langue, le mantra lu chaque matin, et la session de ce navigateur.')}>
            <div className="grid gap-4 desk:grid-cols-2">
              <section className="grid content-start gap-3 rounded-control border border-rule p-4">
                <div>
                  <h3 className="font-bold text-ink">{t('Affichage')}</h3>
                  <p className="mt-1 text-2xs text-muted">{t("Propre à ce navigateur. « Système » suit le réglage clair ou sombre de l'appareil.")}</p>
                </div>
                <div className="w-72 max-w-full">
                  <Segmented label={t('Thème')} options={themeOptions()} value={theme} onChange={setThemeChoice} size="sm" />
                </div>
              </section>
              <section className="grid content-start gap-3 rounded-control border border-rule p-4">
                <div>
                  <h3 className="font-bold text-ink">{t('Langue')}</h3>
                  <p className="mt-1 text-2xs text-muted">{t('Commune au poste : la page, les messages du moteur et les alertes à Hermes la suivent.')}</p>
                </div>
                <div className="w-72 max-w-full">
                  <Segmented label={t('Langue')} options={LANGUAGE_OPTIONS} value={language} onChange={setLanguageChoice} size="sm" />
                </div>
              </section>
            </div>
            <MantraSection />
            <div className="grid gap-4 desk:grid-cols-2">
              <FirstStepsSection />
              <SessionSection />
            </div>
          </Block>
          <Block id="settings-ibkr" title={t('Compte IBKR')} lead={t('Ce que le poste relève d’IBKR en dehors de la passerelle.')}>
            <IbkrLoginCard stack={stack} />
            <FlexSettingsForm />
          </Block>
          <Block
            id="settings-hermes"
            title={t('Hermes')}
            lead={stack.status ? t('L’assistant IA : sa lecture du poste, les analyses du graphique et le bilan d’observation. Le poste relie lui-même l’instance de Docker Compose : ta clé Anthropic suffit.') : t('L’assistant IA : sa lecture du poste, les analyses du graphique et le bilan d’observation. Pour l’instance du projet, ./setup.sh remplit tout.')}
          >
            <HermesKeysCards stack={stack} />
            <div className="grid gap-4 desk:grid-cols-2">
              <VoiceSection />
              <DiscretionSection />
            </div>
            {/* Filled by setup.sh, or by the desk itself under Docker Compose: folded away until wanted. */}
            <details className="rounded-control border border-rule p-4">
              <summary className="cursor-pointer font-bold text-ink">{t('Liaison avec le poste : MCP et routes')}</summary>
              <div className="mt-4">
                <HermesSettingsForm part="link" hermes={hermes} />
              </div>
            </details>
          </Block>
          <Block id="settings-notifications" title={t('Notifications')} lead={t('Les alertes à l’écran et leur son, et ce qui part aussi sur Discord et par mail.')}>
            <div className="grid gap-4 desk:grid-cols-2">
              <AlertsSection />
              <MailForm />
              <HermesSettingsForm part="alerts" hermes={hermes} />
              <NotificationsSection />
            </div>
          </Block>
          <Block id={DATA_SETTINGS_BLOCK} title={t('Données')} lead={t('Les sources facultatives : chaque clé, gratuite, ajoute une fonction au poste. Gardées sur cette machine, jamais réaffichées.')}>
            <DataSourcesForm />
          </Block>
        </div>
      </div>
    </div>
  );
}

// The alerts of the account's watch (margin, day loss, a stock's report or dividend) and the price alerts reached: always
// on screen, with a sound unless unticked; to Discord when Hermes' alert route is on, by mail when an account is set.
function AlertsSection() {
  const [prefs, setPrefs] = useNotificationPrefs();
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Alertes à l’écran')}</h3>
        <p className="mt-1 text-2xs text-muted">
          {t('Réserve de marge basse, perte du jour atteinte, résultats ou dividende d’une valeur détenue, alerte de prix atteinte : chacune s’affiche en haut à droite jusqu’à ce que tu la fermes. Page en arrière-plan, elle arrive aussi dans les notifications du système si le navigateur les permet. Sur Discord avec la route des alertes de Hermes, par mail avec un compte ci-contre.')}
        </p>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.alertSound} onChange={(event) => setPrefs((current) => ({ ...current, alertSound: event.target.checked }))} />
        {t('Sonner à chaque alerte')}
      </label>
      <p className="text-2xs text-muted">{t('Le navigateur ne joue un son qu’après un premier clic dans la page.')}</p>
    </section>
  );
}

// The results of the analyses asked, sent to Discord through Hermes' alert route when ticked, whatever the stock; the
// banner on screen comes anyway.
function NotificationsSection() {
  const [prefs, setPrefs] = useNotificationPrefs();
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Résultats d’analyse')}</h3>
        <p className="mt-1 text-2xs text-muted">
          {t('Le bandeau à l’écran vient toujours. Coché, le verdict, l’essentiel et les niveaux de chaque analyse partent aussi sur Discord par la route des alertes de Hermes, dès qu’elle est enregistrée.')}
        </p>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.analysisDiscord} onChange={(event) => setPrefs((current) => ({ ...current, analysisDiscord: event.target.checked }))} />
        {t('Envoyer les résultats d’analyse sur Discord')}
      </label>
      <p className="text-2xs text-muted">{t('Coché, le téléphone lit à voix haute le verdict de chaque analyse, par Home Assistant, quand le moteur en connaît le webhook.')}</p>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.analysisPhone} onChange={(event) => setPrefs((current) => ({ ...current, analysisPhone: event.target.checked }))} />
        {t('Lire les résultats d’analyse sur le téléphone')}
      </label>
    </section>
  );
}

// What Hermes may read of the account: ticked, proportions only (percent of the account, R), never an amount nor a
// quantity, so that no figure of the account reaches the model; the prices stay. The screen shows everything as before.
function DiscretionSection() {
  const [prefs, setPrefs] = useHermesPrefs();
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Mode discret pour Hermes')}</h3>
        <p className="mt-1 text-2xs text-muted">
          {t('Coché, Hermes ne lit du compte que des proportions : positions en pour cent du compte, résultats en pour cent et en R, jamais un montant ni une quantité. Les prix restent ceux du marché. Ce que le modèle reçoit suit ; l’écran ne change pas.')}
        </p>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.discreet} onChange={(event) => setPrefs((current) => ({ ...current, discreet: event.target.checked }))} />
        {t('Ne donner à Hermes que des proportions, jamais de montants')}
      </label>
    </section>
  );
}

// The guide of a new desk, brought back over the chart with its steps unticked.
function FirstStepsSection() {
  const steps = useFirstSteps();
  const [shown, setShown] = useState(false);
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Premiers pas')}</h3>
        <p className="mt-1 text-2xs text-muted">{t('Le guide des nouveaux venus, en bas à gauche du graphique : ouvrir une valeur, préparer un trade, l’envoyer, fixer ses limites, demander une analyse.')}</p>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => {
            steps.reset();
            setShown(true);
          }}
          className="w-fit rounded-control border border-rule px-3 py-1.5 text-2xs hover:border-set"
        >
          {t('Revoir les premiers pas')}
        </button>
        {shown && <span className="text-2xs text-muted">{t('Le guide est de retour sur le graphique.')}</span>}
      </div>
    </section>
  );
}

// The spoken conversation with Hermes on the chart (Cmd+E), and how the trader's turn ends; off, the shortcut is the
// browser's again.
function VoiceSection() {
  const [prefs, setPrefs] = useHermesPrefs();
  const endOptions = [
    { value: 'key', label: t('À la touche'), title: t('Parle aussi longtemps que tu veux, pauses comprises, puis {key} envoie.', { key: VOICE_KEY }) },
    { value: 'silence', label: t('Au silence'), title: t('Une pause d’une seconde envoie ta phrase, et ta voix coupe Hermes.') },
  ] as const;
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Conversation vocale')}</h3>
        <p className="mt-1 text-2xs text-muted">
          {t('{key}, sur n’importe quelle page, ouvre le micro et Hermes t’écoute ; {key} encore envoie ce que tu as dit, ou le coupe quand il parle ; Échap ferme la conversation. Il regarde le graphique avec toi, répond à voix haute et agit sur le poste. Décoché, le raccourci revient au navigateur.', { key: VOICE_KEY })}
        </p>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.voice} onChange={(event) => setPrefs((current) => ({ ...current, voice: event.target.checked }))} />
        {t('Parler à Hermes avec {key}', { key: VOICE_KEY })}
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <span>{t('Fin de phrase')}</span>
        <div className="w-56 max-w-full">
          <Segmented label={t('Fin de phrase')} options={endOptions} value={prefs.voiceEnd} onChange={(voiceEnd) => setPrefs((current) => ({ ...current, voiceEnd }))} size="sm" />
        </div>
        <span className="text-2xs text-muted">{endOptions.find((option) => option.value === prefs.voiceEnd)?.title}</span>
      </div>
    </section>
  );
}

// The session this browser holds, closed on its button: the login screen comes back. Nothing on a desk without a password.
function SessionSection() {
  const session = useEngineData<SessionState>(API.session);
  const [error, setError] = useState<string | null>(null);
  if (!session.data?.required) return null;
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Session')}</h3>
        <p className="mt-1 text-2xs text-muted">{t('Ouverte avec le mot de passe du poste. Fermée, le poste le demande à nouveau dans ce navigateur.')}</p>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => closeSession().catch((failure: unknown) => setError(errorText(failure)))} className="btn btn-secondary">
          {t('Se déconnecter')}
        </button>
        {error && (
          <p role="alert" className="text-2xs text-critical-ink">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

// The words read at the desk's first opening of the day (MantraGate), the trader's own: kept by the engine, edited here.
function MantraSection() {
  const [mantra, setMantra] = useMantra();
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{t('Mantra du matin')}</h3>
        <p className="mt-1 text-2xs text-muted">
          {t("Facultatif, coupé tant qu'il est vide. Tes propres phrases, une par ligne, lues à la première ouverture du poste de la journée, avant le graphique : une ligne finie par « ? » se répond par oui ou non avant d'entrer.")}
        </p>
      </div>
      <textarea aria-label={t('Mantra du matin')} value={mantra} onChange={(event) => setMantra(event.target.value)} placeholder={exampleMantra()} rows={6} maxLength={1000} className="field max-w-xl resize-y px-2 py-1.5" />
      <div className="flex flex-wrap gap-2">
        {mantra.trim() === '' && (
          <button type="button" onClick={() => setMantra(exampleMantra())} className="btn btn-secondary btn-sm">
            {t('Partir de l’exemple')}
          </button>
        )}
        {/* Today's reading forgotten in this browser: the page opens again on the mantra. */}
        <button
          type="button"
          onClick={() => {
            try {
              localStorage.removeItem(MANTRA_READ_KEY);
            } catch {
              // Blocked storage: nothing was kept.
            }
            location.reload();
          }}
          className="btn btn-secondary btn-sm"
        >
          {t('Relire maintenant')}
        </button>
      </div>
    </section>
  );
}
