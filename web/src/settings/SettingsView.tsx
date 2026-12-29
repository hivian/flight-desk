import { useRef, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import { wants } from '../../../shared/notices.ts';
import { NOTICE_KINDS, NOTICE_PLACES, type MailStatus, type NoticeKind, type NoticePlace, type SessionState, type WebhookStatus } from '../../../shared/schemas.ts';
import { DeviceForm, signOff } from './DeviceForm.tsx';
import { useNotificationPrefs } from './notification-prefs.ts';
import { useHermesPrefs, useVoiceInstalled } from './hermes-prefs.ts';
import { closeSession, errorText } from '../api.ts';
import { setThemeChoice, THEME_CHOICES, useThemeChoice, type ThemeChoice } from '../theme.ts';
import { Block } from '../analysis/performance-pieces.tsx';
import { AnchorNav } from '../shell/anchor-nav.tsx';
import { Segmented, ViewHeader } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { DataSourcesForm } from './DataSourcesForm.tsx';
import { FlexSettingsForm } from './FlexSettingsForm.tsx';
import { DATA_SETTINGS_BLOCK, IBKR_SETTINGS_BLOCK } from '../shell/open-settings.ts';
import { HermesSettingsForm } from './HermesSettingsForm.tsx';
import { MailForm } from './MailForm.tsx';
import { HermesKeysCards, IbkrLoginCard, useStack } from './StackForms.tsx';
import { WebhookForm } from './WebhookForm.tsx';
import { MANTRA_READ_KEY, exampleMantra, useMantra } from '../shell/mantra.ts';
import { VOICE_KEY } from '../voice/use-voice.ts';

const THEME_OPTIONS = (Object.keys(THEME_CHOICES) as ThemeChoice[]).map((value) => ({ value, label: THEME_CHOICES[value] }));

// The page's blocks, in order, each reached from the row of anchors; within them, each setting in a frame of its own.
// In the order of a desk set up: itself, its broker, its AI, what it tells, the optional sources.
const BLOCKS = [
  { id: 'settings-desk', label: 'The desk' },
  { id: IBKR_SETTINGS_BLOCK, label: 'IBKR account' },
  { id: 'settings-hermes', label: 'Hermes' },
  { id: 'settings-notifications', label: 'Notifications' },
  { id: DATA_SETTINGS_BLOCK, label: 'Data' },
];

export function SettingsView() {
  const theme = useThemeChoice();
  const stack = useStack();
  const webhook = useEngineData<WebhookStatus>(API.webhookSettings);
  const scroller = useRef<HTMLDivElement>(null);
  return (
    <div ref={scroller} className="relative min-h-0 overflow-auto px-4 pb-6 desk:px-8">
      <div className="mx-auto grid max-w-4xl pt-5">
        <ViewHeader title="Settings" />
        <AnchorNav anchors={BLOCKS} scroller={scroller} />
        <div className="grid divide-y divide-rule-strong">
          <Block id="settings-desk" title="The desk">
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-rule p-4">
              <div>
                <h3 className="font-bold text-ink">Theme</h3>
                <p className="mt-1 text-2xs text-muted">For this browser only.</p>
              </div>
              <div className="w-72 max-w-full">
                <Segmented label="Theme" options={THEME_OPTIONS} value={theme} onChange={setThemeChoice} size="sm" />
              </div>
            </section>
            <MantraSection />
          </Block>
          <Block id={IBKR_SETTINGS_BLOCK} title="IBKR account">
            <IbkrLoginCard stack={stack} />
            <FlexSettingsForm />
          </Block>
          <Block
            id="settings-hermes"
            title="Hermes"
            lead={stack.status ? 'The desk’s AI assistant. All he needs is your Claude API key.' : 'The desk’s AI assistant. Docker Compose or ./setup.sh installs and connects him.'}
          >
            <HermesKeysCards stack={stack} />
            <div className="grid gap-4 desk:grid-cols-2">
              <VoiceSection />
              <DiscretionSection />
            </div>
            {/* Filled by setup.sh, or by the desk itself under Docker Compose: folded away until wanted. */}
            <details className="rounded-control border border-rule p-4">
              <summary className="cursor-pointer font-bold text-ink">Connection to the desk (MCP and webhooks)</summary>
              <div className="mt-4">
                <HermesSettingsForm />
              </div>
            </details>
          </Block>
          <Block id="settings-notifications" title="Notifications">
            <div className="grid gap-4 desk:grid-cols-2">
              <NoticesSection webhook={webhook.data?.configured ?? false} />
              <DeviceForm />
              <AlertsSection />
              <MailForm />
              <WebhookForm webhook={webhook} />
            </div>
          </Block>
          <Block id={DATA_SETTINGS_BLOCK} title="Data" lead="Optional: each key is free and adds a feature. Keys stay on this machine and are never shown again.">
            <DataSourcesForm />
          </Block>
          <SessionSection />
        </div>
      </div>
    </div>
  );
}

// The alerts of the account's watch (margin, day loss, a stock's report or dividend) and the price alerts reached: always
// on screen, with a sound unless unticked.
function AlertsSection() {
  const [prefs, setPrefs] = useNotificationPrefs();
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <h3 className="font-bold text-ink">Alerts on screen</h3>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.alertSound} onChange={(event) => setPrefs((current) => ({ ...current, alertSound: event.target.checked }))} />
        Play a sound for each alert
      </label>
      <p className="text-2xs text-muted">The browser stays silent until you click in the page.</p>
    </section>
  );
}

const KIND_COPY: Record<NoticeKind, string> = {
  fill: 'Orders filled',
  account: 'Margin cushion',
  dayLoss: 'Day loss',
  events: 'Earnings and dividends',
  price: 'Price alerts',
  analysis: 'Hermes’ analyses',
  signal: 'Daily signal',
  weekly: 'Weekly review',
  note: 'Sunday notes',
  conversation: 'Conversation notes',
};
const PLACE_COPY: Record<NoticePlace, string> = { phone: 'Phone', webhook: 'Webhook', mail: 'Email' };

// What leaves the desk, kind by kind and place by place; nothing ticked, it stays on screen and in the journal.
// The webhook's column comes once it is set; ponytail: the mail's too, at the next opening of the page.
function NoticesSection({ webhook }: { webhook: boolean }) {
  const [prefs, setPrefs] = useNotificationPrefs();
  const { data: mail } = useEngineData<MailStatus>(API.mailSettings);
  const places: NoticePlace[] = ['phone', ...(webhook ? (['webhook'] as const) : []), ...(mail?.configured ? (['mail'] as const) : [])];
  const flipped = <T,>(list: T[], one: T) => (list.includes(one) ? list.filter((each) => each !== one) : [...list, one]);
  const flip = (place: NoticePlace, kind: NoticeKind) =>
    setPrefs((current) => (kind === 'dayLoss' ? { ...current, dayLoss: flipped(current.dayLoss, place) } : { ...current, [place]: flipped(current[place], kind) }));
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4 desk:col-span-2">
      <div>
        <h3 className="font-bold text-ink">What you receive</h3>
        <p className="mt-1 text-2xs text-muted">Everything shows on screen and stays in the journal. Tick what should also reach you elsewhere.</p>
      </div>
      <table className="w-full max-w-prose">
        <thead className="text-2xs text-ink-2">
          <tr>
            <td />
            {places.map((place) => (
              <th key={place} scope="col" className="w-18 pb-1 font-normal">
                {PLACE_COPY[place]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule border-t border-rule">
          {NOTICE_KINDS.map((kind) => (
            <tr key={kind}>
              <th scope="row" className="py-1.5 text-left font-normal">
                {KIND_COPY[kind]}
              </th>
              {places.map((place) => (
                <td key={place} className="text-center text-muted">
                  {(NOTICE_PLACES[kind] as readonly NoticePlace[]).includes(place) ? (
                    <label className="grid place-items-center">
                      <input type="checkbox" aria-label={`${KIND_COPY[kind]}, ${PLACE_COPY[place]}`} checked={wants(prefs, place, kind)} onChange={() => flip(place, kind)} />
                    </label>
                  ) : (
                    '—'
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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
        <h3 className="font-bold text-ink">Discreet mode for Hermes</h3>
        <p className="mt-1 text-2xs text-muted">
          The eye in the top bar only hides amounts on your screen. This hides them from Hermes, and so from the AI model behind him: he reads percentages and R, never an amount or a quantity. Prices stay readable.
        </p>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={prefs.discreet} onChange={(event) => setPrefs((current) => ({ ...current, discreet: event.target.checked }))} />
        Give Hermes percentages only, never amounts
      </label>
    </section>
  );
}

const VOICE_GUIDE = 'https://github.com/hivian/flight-desk/blob/main/docs/HERMES.md#voice-at-the-desk';

// The spoken conversation with Hermes on the chart (Cmd+E), and how the trader's turn ends; off, the shortcut is the
// browser's again. Without its speech servers, how to add them. Then what he draws of himself: at once, or on demand.
function VoiceSection() {
  const [prefs, setPrefs] = useHermesPrefs();
  const installed = useVoiceInstalled();
  const endOptions = [
    { value: 'key', label: 'With the key', title: t('Talk as long as you like, pauses included, then {key} sends.', { key: VOICE_KEY }) },
    { value: 'silence', label: 'After a pause', title: 'A one-second pause sends what you said. Speaking interrupts Hermes.' },
  ] as const;
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <h3 className="font-bold text-ink">Voice conversation</h3>
      {installed === false && (
        <p className="text-2xs text-muted">
          Not installed: it needs two speech servers, about 4 GB of memory.{' '}
          <a href={VOICE_GUIDE} target="_blank" rel="noreferrer" className="whitespace-nowrap text-set underline">
            How to add it
          </a>
        </p>
      )}
      {installed && (
        <>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={prefs.voice} onChange={(event) => setPrefs((current) => ({ ...current, voice: event.target.checked }))} />
            {t('Talk to Hermes with {key}', { key: VOICE_KEY })}
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <span>Send what you say</span>
            <div className="w-56 max-w-full">
              <Segmented label="Send what you say" options={endOptions} value={prefs.voiceEnd} onChange={(voiceEnd) => setPrefs((current) => ({ ...current, voiceEnd }))} size="sm" />
            </div>
            <span className="text-2xs text-muted">{endOptions.find((option) => option.value === prefs.voiceEnd)?.title}</span>
          </div>
        </>
      )}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={prefs.draws} onChange={(event) => setPrefs((current) => ({ ...current, draws: event.target.checked }))} />
        <span className="grid">
          Hermes draws on the chart without asking
          <span className="text-2xs text-muted">Off, his drawings wait for “Show on the chart”. What you ask him to draw always shows.</span>
        </span>
      </label>
    </section>
  );
}

// The session this browser holds, closed on its button: the login screen comes back. Nothing on a desk without a password.
function SessionSection() {
  const session = useEngineData<SessionState>(API.session);
  const [error, setError] = useState<string | null>(null);
  if (!session.data?.required) return null;
  return (
    <Block id="settings-session" title="Session" lead="Once logged out, this browser asks for the password again and stops receiving notifications.">
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => signOff().catch(() => undefined).then(closeSession).catch((failure: unknown) => setError(errorText(failure)))} className="btn btn-secondary">
          Log out
        </button>
        {error && (
          <p role="alert" className="text-2xs text-critical-ink">
            {error}
          </p>
        )}
      </div>
    </Block>
  );
}

// The words read at the desk's first opening of the day (MantraGate), the trader's own: kept by the engine, edited here.
function MantraSection() {
  const [mantra, setMantra] = useMantra();
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">Morning mantra</h3>
        <p className="mt-1 text-2xs text-muted">
          Your own words, one line each, shown when you first open the desk each day. Leave empty to skip it.
        </p>
      </div>
      <textarea aria-label="Morning mantra" value={mantra} onChange={(event) => setMantra(event.target.value)} placeholder={exampleMantra()} rows={6} maxLength={1000} className="field max-w-xl resize-y px-2 py-1.5" />
      <div className="flex flex-wrap gap-2">
        {mantra.trim() === '' && (
          <button type="button" onClick={() => setMantra(exampleMantra())} className="btn btn-secondary btn-sm">
            Start from the example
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
          Read again now
        </button>
      </div>
    </section>
  );
}
