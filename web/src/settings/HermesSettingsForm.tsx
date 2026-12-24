import { useState } from 'react';
import { API, MCP_PATH } from '../../../shared/api.ts';
import { DOCKER_HOST_IP, type HermesRoute, type HermesSettings, type HermesSettingsChange, type RouteChange } from '../../../shared/schemas.ts';
import { deleteJson, errorText, postJson, putJson } from '../api.ts';
import { dateFormat } from '../format.ts';
import { Dialog } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { t } from '../../../shared/text.ts';
import { LAB_ENABLED } from '../../../shared/lab.ts';

const LAST_CALL = dateFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
// Hermes resolves ${VAR} in MCP headers from its own .env: the token stays out of config.yaml.
const TOKEN_VARIABLE = 'FLIGHT_DESK_MCP_TOKEN';
// The project's Hermes instance, its webhooks on this machine's loopback (hermes/docker-compose.yml).
const HERMES_WEBHOOKS = 'http://127.0.0.1:8645/webhooks';

type TokenAction = 'replace' | 'revoke';
const TOKEN_CONFIRM: Record<TokenAction, { label: string; text: string }> = {
  replace: { label: 'Replace the token', text: 'Hermes cannot connect until you put the new token in his configuration.' },
  revoke: { label: 'Revoke the token', text: 'Hermes loses all access to the desk.' },
};

type RouteForm = { enabled: boolean; url: string; secret: string };
type Form = { mcpEnabled: boolean; mcpHost: string; mcpPort: string; alerts: RouteForm; reviews: RouteForm; analyses: RouteForm; trader: RouteForm };
const routeForm = (route: HermesRoute): RouteForm => ({ enabled: route.enabled, url: route.url ?? '', secret: '' });
const formOf = ({ mcp, alerts, reviews, analyses, trader }: HermesSettings): Form => ({
  mcpEnabled: mcp.enabled,
  mcpHost: mcp.host,
  mcpPort: String(mcp.port),
  alerts: routeForm(alerts),
  reviews: routeForm(reviews),
  analyses: routeForm(analyses),
  trader: routeForm(trader),
});
// A secret left empty keeps the stored one.
const routeChange = ({ enabled, url, secret }: RouteForm): RouteChange => ({
  enabled,
  url: url.trim() === '' ? null : url.trim(),
  ...(secret.trim() !== '' && { secret: secret.trim() }),
});
const changeOf = (form: Form): HermesSettingsChange => ({
  mcpEnabled: form.mcpEnabled,
  mcpHost: form.mcpHost.trim(),
  mcpPort: Number(form.mcpPort),
  alerts: routeChange(form.alerts),
  reviews: routeChange(form.reviews),
  analyses: routeChange(form.analyses),
  trader: routeChange(form.trader),
});

// One read of the settings for the page's two forms, so that each saves the other's part as last stored.
export const useHermesSettings = () => useEngineData<HermesSettings>(API.hermesSettings);
type HermesData = ReturnType<typeof useHermesSettings>;

type RouteSectionProps = {
  title: string;
  intro: string;
  check: { label: string; hint?: string };
  placeholder: string;
  stored: HermesRoute;
  form: RouteForm;
  onEdit: (change: Partial<RouteForm>) => void;
  children?: React.ReactNode;
};

function RouteSection({ title, intro, check, placeholder, stored, form, onEdit, children }: RouteSectionProps) {
  return (
    <section className="grid content-start gap-3 rounded-control border border-rule p-4">
      <div>
        <h3 className="font-bold text-ink">{title}</h3>
        <p className="mt-1 text-2xs text-muted">{intro}</p>
      </div>
      <Check checked={form.enabled} onChange={(enabled) => onEdit({ enabled })} label={check.label} hint={check.hint} />
      <label className="grid gap-1">
        <span className="text-2xs text-ink-2">Webhook address</span>
        <input value={form.url} onChange={(event) => onEdit({ url: event.target.value })} placeholder={placeholder} className="field" />
      </label>
      <label className="grid gap-1">
        <span className="text-2xs text-ink-2">Webhook secret</span>
        <input
          type="password"
          autoComplete="off"
          value={form.secret}
          onChange={(event) => onEdit({ secret: event.target.value })}
          placeholder={stored.secretSet ? 'Saved, leave empty to keep it' : 'Given by Hermes when the webhook was created'}
          className="field"
        />
      </label>
      {children}
    </section>
  );
}

function McpStatusLine({ settings }: { settings: HermesSettings }) {
  const { status, host, port } = settings.mcp;
  const lastCall = status.lastCallAt === null ? 'no call from Hermes since the engine started' : t('last call from Hermes on {when}', { when: LAST_CALL.format(status.lastCallAt) });
  if (status.state === 'listening') return <p className="text-ink-2">{t('Open on {host}:{port}, {lastCall}.', { host, port, lastCall })}</p>;
  if (status.state === 'error') return <p className="text-critical-ink">{status.error}</p>;
  return <p className="text-ink-2">{status.error ?? 'Off: Hermes cannot read the desk.'}</p>;
}

function Check({ checked, onChange, label, hint }: { checked: boolean; onChange: (checked: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 accent-set" />
      <span>
        <span className="text-ink">{label}</span>
        {hint && <span className="block text-2xs text-muted">{hint}</span>}
      </span>
    </label>
  );
}

// Two parts of one setting, each with its own button: the alerts' route (in Notifications), and the link Hermes reads
// the desk by with its routes that call the model.
export function HermesSettingsForm({ part, hermes }: { part: 'alerts' | 'link'; hermes: HermesData }) {
  const { data: settings, error: loadError, set: setSettings } = hermes;
  // What the trader typed and has not saved yet; null shows the settings as stored. A token change answers with the
  // settings too, and leaves it alone.
  const [draft, setDraft] = useState<Form | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TokenAction | null>(null);

  if (!settings) {
    return <p className={loadError ? 'text-critical-ink' : 'text-muted'}>{loadError ? t('Settings not loaded: {error}', { error: loadError }) : 'Loading the settings…'}</p>;
  }
  const form = draft ?? formOf(settings);

  const edit = (change: Partial<Form>) => {
    setDraft({ ...form, ...change });
    setSaved(false);
  };
  const run = <T,>(request: Promise<T>, apply: (next: T) => void) => {
    setBusy(true);
    setError(null);
    return request
      .then((next) => {
        apply(next);
        return true;
      })
      .catch((failure: unknown) => {
        setError(errorText(failure));
        return false;
      })
      .finally(() => setBusy(false));
  };
  const save = () => {
    const typed = changeOf(form);
    const kept = changeOf(formOf(settings));
    const change = part === 'alerts' ? { ...kept, alerts: typed.alerts } : { ...typed, alerts: kept.alerts };
    const stored = (next: HermesSettings) => {
      setSettings(next);
      setDraft(null);
    };
    void run(putJson<HermesSettings>(API.hermesSettings, change), stored).then((done) => done && setSaved(true));
  };
  const tokenActions: Record<TokenAction, () => void> = {
    replace: () =>
      void run(postJson<{ token: string; settings: HermesSettings }>(API.mcpToken, {}), ({ token: created, settings: next }) => {
        setToken(created);
        setSettings(next);
      }),
    revoke: () =>
      void run(deleteJson<HermesSettings>(API.mcpToken), (next) => {
        setSettings(next);
        setToken(null);
      }),
  };
  // Sends through the route as saved, not as typed.
  const testAlert = () => {
    setTested(null);
    void run(postJson(API.testAlert, {}), () => setTested('Sent: check your Discord channel.'));
  };
  const url = `http://${settings.mcp.host}:${settings.mcp.port}${MCP_PATH}`;
  const snippet = `mcp_servers:\n  flight-desk:\n    url: ${url}\n    headers:\n      Authorization: "Bearer \${${TOKEN_VARIABLE}}"`;
  const outcome = (
    <>
      {saved && <span className="text-2xs text-ink-2">Saved.</span>}
      {error && <span className="text-2xs text-critical-ink">{error}</span>}
    </>
  );

  if (part === 'alerts') {
    return (
      <form
        aria-label="Alerts on Discord"
        className="grid"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <RouteSection
          title="Alerts on Discord"
          intro="Hermes posts what is ticked for Discord in your channel, word for word. It is instant and free: the model is not called."
          check={{ label: 'Send the alerts' }}
          placeholder={`${HERMES_WEBHOOKS}/flight-desk`}
          stored={settings.alerts}
          form={form.alerts}
          onEdit={(change) => edit({ alerts: { ...form.alerts, ...change } })}
        >
          <div className="flex flex-wrap items-baseline gap-3">
            <button type="submit" disabled={busy} className="btn btn-primary">
              Save
            </button>
            <button type="button" disabled={busy || !settings.alerts.enabled} onClick={testAlert} className="btn btn-secondary text-2xs">
              Send a test alert
            </button>
            {tested && <span className="text-2xs text-ink-2">{tested}</span>}
            {outcome}
          </div>
        </RouteSection>
      </form>
    );
  }

  return (
    <form
      className="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <section className="grid content-start gap-3 rounded-control border border-rule p-4">
        <div>
          <h3 className="font-bold text-ink">Hermes connection (MCP)</h3>
          <p className="mt-1 text-2xs text-muted">
            Through here, Hermes reads the desk and writes his analyses. This connection gives no way to place, change or cancel an order.
          </p>
        </div>
        <McpStatusLine settings={settings} />
        <Check checked={form.mcpEnabled} onChange={(mcpEnabled) => edit({ mcpEnabled })} label="Open the connection" />
        <div className="flex flex-wrap gap-3">
          <label className="grid gap-1">
            <span className="text-2xs text-ink-2">Address</span>
            <input value={form.mcpHost} onChange={(event) => edit({ mcpHost: event.target.value })} className="field w-44 tabular-nums" />
          </label>
          <label className="grid gap-1">
            <span className="text-2xs text-ink-2">Port</span>
            <input
              inputMode="numeric"
              value={form.mcpPort}
              onChange={(event) => edit({ mcpPort: event.target.value })}
              className="field w-24 text-right tabular-nums"
            />
          </label>
        </div>
        <p className="text-2xs text-muted">
          {t('Hermes runs in Docker: keep {ip}, this machine’s address as seen from there. 127.0.0.1 does not work.', { ip: DOCKER_HOST_IP })}
        </p>

        <div className="grid gap-2 border-t border-rule pt-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-ink">Token</span>
            <span className="text-2xs text-ink-2">{settings.mcp.tokenSet ? 'Set.' : 'None: the connection stays closed.'}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => (settings.mcp.tokenSet ? setConfirming('replace') : tokenActions.replace())}
              className="btn btn-secondary text-2xs"
            >
              {settings.mcp.tokenSet ? 'Replace the token' : 'Generate a token'}
            </button>
            {settings.mcp.tokenSet && (
              <button type="button" disabled={busy} onClick={() => setConfirming('revoke')} className="btn btn-secondary text-2xs">
                Revoke
              </button>
            )}
          </div>
          {token && (
            <div className="grid gap-1.5">
              <p className="text-2xs text-warning">
                {t('Copy it now into Hermes’ .env, as {variable}: it will not be shown again.', { variable: TOKEN_VARIABLE })}
              </p>
              <div className="flex gap-2">
                <input readOnly value={token} onFocus={(event) => event.target.select()} aria-label="New token" className="field min-w-0 flex-1 font-mono text-2xs" />
                <button type="button" onClick={() => void navigator.clipboard.writeText(token)} className="btn btn-secondary text-2xs">
                  Copy
                </button>
              </div>
            </div>
          )}
          <div className="grid gap-1">
            <span className="text-2xs text-ink-2">Goes in Hermes’ config.yaml; the token is read from his .env</span>
            <pre className="overflow-x-auto rounded-control border border-rule bg-night px-3 py-2 text-2xs text-ink-2">{snippet}</pre>
          </div>
        </div>
      </section>

      <RouteSection
        title="Chart analyses"
        intro="What you ask in Hermes’ window goes through this webhook, with the chart on screen. He answers and draws on the desk."
        check={{ label: 'Send my questions to Hermes', hint: 'Calls the model, with the flight-desk-analyst skill.' }}
        placeholder={`${HERMES_WEBHOOKS}/flight-desk-analyst`}
        stored={settings.analyses}
        form={form.analyses}
        onEdit={(change) => edit({ analyses: { ...form.analyses, ...change } })}
      />

      {LAB_ENABLED && (
        <RouteSection
          title="Lab"
          intro="In the Lab view, Hermes trades alone on the real history, on a simulated ledger that reaches no broker. Each turn, the engine tells it through this route; it reads and acts through MCP (the lab_* tools), then hands back with lab_end_turn."
          check={{ label: 'Tell Hermes at each turn of the lab', hint: 'Route with a model and the flight-desk-trader skill. One turn = one model call.' }}
          placeholder={`${HERMES_WEBHOOKS}/flight-desk-trader`}
          stored={settings.trader}
          form={form.trader}
          onEdit={(change) => edit({ trader: { ...form.trader, ...change } })}
        />
      )}

      <RouteSection
        title="Observation review"
        intro="At the end of an observation month, Hermes goes back over it and writes his review. One call, none per trade."
        check={{ label: 'Ask Hermes for a review when the observation ends', hint: 'Calls the model.' }}
        placeholder={`${HERMES_WEBHOOKS}/flight-desk-coach`}
        stored={settings.reviews}
        form={form.reviews}
        onEdit={(change) => edit({ reviews: { ...form.reviews, ...change } })}
      />

      <div className="flex items-baseline gap-3 border-t border-rule pt-4">
        <button type="submit" disabled={busy} className="btn btn-primary">
          Save
        </button>
        {outcome}
      </div>

      <Dialog
        open={confirming !== null}
        label={confirming ? TOKEN_CONFIRM[confirming].label : ''}
        onClose={() => setConfirming(null)}
        className="mt-[20vh] w-[min(380px,calc(100vw-32px))]"
      >
        {confirming && (
          <div className="grid gap-3 p-4">
            <p className="text-ink-2">{TOKEN_CONFIRM[confirming].text}</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirming(null)} className="btn btn-secondary">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirming(null);
                  tokenActions[confirming]();
                }}
                className="btn btn-danger"
              >
                {TOKEN_CONFIRM[confirming].label}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </form>
  );
}
