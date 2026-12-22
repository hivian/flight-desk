import { useState } from 'react';
import { API, MCP_PATH } from '../../../shared/api.ts';
import { DOCKER_HOST_IP, type HermesRoute, type HermesSettings, type HermesSettingsChange, type RouteChange } from '../../../shared/schemas.ts';
import { deleteJson, errorText, postJson, putJson } from '../api.ts';
import { dateFormat } from '../format.ts';
import { Dialog } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { msg, t, translated } from '../../../shared/i18n.ts';
import { LAB_ENABLED } from '../../../shared/lab.ts';

const LAST_CALL = dateFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
// Hermes resolves ${VAR} in MCP headers from its own .env: the token stays out of config.yaml.
const TOKEN_VARIABLE = 'FLIGHT_DESK_MCP_TOKEN';
// The project's Hermes instance, its webhooks on this machine's loopback (hermes/docker-compose.yml).
const HERMES_WEBHOOKS = 'http://127.0.0.1:8645/webhooks';

type TokenAction = 'replace' | 'revoke';
const TOKEN_CONFIRM: Record<TokenAction, { label: string; text: string }> = translated({
  replace: { label: msg('Remplacer le jeton'), text: msg("Hermes ne pourra plus se connecter tant que tu n'auras pas mis le nouveau jeton dans sa configuration.") },
  revoke: { label: msg('Révoquer le jeton'), text: msg('Hermes perd tout accès au poste.') },
});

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
  check: { label: string; hint: string };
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
        <span className="text-2xs text-ink-2">{t('Adresse de la route')}</span>
        <input value={form.url} onChange={(event) => onEdit({ url: event.target.value })} placeholder={placeholder} className="field" />
      </label>
      <label className="grid gap-1">
        <span className="text-2xs text-ink-2">{t('Secret de la route')}</span>
        <input
          type="password"
          autoComplete="off"
          value={form.secret}
          onChange={(event) => onEdit({ secret: event.target.value })}
          placeholder={stored.secretSet ? t('Défini : laisse vide pour le garder') : t('Le secret donné par Hermes à la création de la route')}
          className="field"
        />
      </label>
      {children}
    </section>
  );
}

function McpStatusLine({ settings }: { settings: HermesSettings }) {
  const { status, host, port } = settings.mcp;
  const lastCall = status.lastCallAt === null ? t('aucun appel de Hermes depuis le démarrage du moteur') : t('dernier appel de Hermes le {when}', { when: LAST_CALL.format(status.lastCallAt) });
  if (status.state === 'listening') return <p className="text-ink-2">{t('Ouverte sur {host}:{port}, {lastCall}.', { host, port, lastCall })}</p>;
  if (status.state === 'error') return <p className="text-critical-ink">{status.error}</p>;
  return <p className="text-ink-2">{status.error ?? t('Coupée : Hermes ne peut pas lire le poste.')}</p>;
}

function Check({ checked, onChange, label, hint }: { checked: boolean; onChange: (checked: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 accent-set" />
      <span>
        <span className="text-ink">{label}</span>
        <span className="block text-2xs text-muted">{hint}</span>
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
    return <p className={loadError ? 'text-critical-ink' : 'text-muted'}>{loadError ? t('Réglages non chargés : {error}', { error: loadError }) : t('Chargement des réglages…')}</p>;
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
    void run(postJson(API.testAlert, {}), () => setTested(t('Envoyée : regarde ton salon Discord.')));
  };
  const url = `http://${settings.mcp.host}:${settings.mcp.port}${MCP_PATH}`;
  const snippet = `mcp_servers:\n  flight-desk:\n    url: ${url}\n    headers:\n      Authorization: "Bearer \${${TOKEN_VARIABLE}}"`;
  const outcome = (
    <>
      {saved && <span className="text-2xs text-ink-2">{t('Enregistré.')}</span>}
      {error && <span className="text-2xs text-critical-ink">{error}</span>}
    </>
  );

  if (part === 'alerts') {
    return (
      <form
        aria-label={t('Alertes sur Discord')}
        className="grid"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <RouteSection
          title={t('Alertes sur Discord')}
          intro={t('Positions sans stop, réserve de marge, perte du jour, trade sans décision et fin de séance : le moteur les envoie à une route webhook de Hermes en livraison directe, qui les poste telles quelles sur Discord, sans modèle.')}
          check={{ label: t('Envoyer les alertes'), hint: t('Route sans modèle : le texte arrive à la seconde et ne coûte rien.') }}
          placeholder={`${HERMES_WEBHOOKS}/flight-desk`}
          stored={settings.alerts}
          form={form.alerts}
          onEdit={(change) => edit({ alerts: { ...form.alerts, ...change } })}
        >
          <div className="flex flex-wrap items-baseline gap-3">
            <button type="submit" disabled={busy} className="btn btn-primary">
              {t('Enregistrer')}
            </button>
            <button type="button" disabled={busy || !settings.alerts.enabled} onClick={testAlert} className="btn btn-secondary text-2xs">
              {t("Envoyer une alerte d'essai")}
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
          <h3 className="font-bold text-ink">{t('Connexion de Hermes (MCP)')}</h3>
          <p className="mt-1 text-2xs text-muted">
            {t("Hermes lit les trades, les décisions et le compte, et écrit ses verdicts et ses revues. Cette connexion n'offre aucun moyen de passer, modifier ou annuler un ordre.")}
          </p>
        </div>
        <McpStatusLine settings={settings} />
        <Check
          checked={form.mcpEnabled}
          onChange={(mcpEnabled) => edit({ mcpEnabled })}
          label={t('Ouvrir la connexion')}
          hint={t("Le moteur écoute sur l'adresse ci-dessous, à part de l'interface du poste.")}
        />
        <div className="flex flex-wrap gap-3">
          <label className="grid gap-1">
            <span className="text-2xs text-ink-2">{t('Adresse')}</span>
            <input value={form.mcpHost} onChange={(event) => edit({ mcpHost: event.target.value })} className="field w-44 tabular-nums" />
          </label>
          <label className="grid gap-1">
            <span className="text-2xs text-ink-2">{t('Port')}</span>
            <input
              inputMode="numeric"
              value={form.mcpPort}
              onChange={(event) => edit({ mcpPort: event.target.value })}
              className="field w-24 text-right tabular-nums"
            />
          </label>
        </div>
        <p className="text-2xs text-muted">
          {t('Hermes tourne dans Docker : l’adresse est celle de la machine vue depuis son réseau, la passerelle du réseau flight-desk ({ip}). 127.0.0.1 ne lui est pas joignable.', { ip: DOCKER_HOST_IP })}
        </p>

        <div className="grid gap-2 border-t border-rule pt-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-ink">{t('Jeton')}</span>
            <span className="text-2xs text-ink-2">{settings.mcp.tokenSet ? t('Défini.') : t('Aucun : la connexion reste fermée.')}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => (settings.mcp.tokenSet ? setConfirming('replace') : tokenActions.replace())}
              className="btn btn-secondary text-2xs"
            >
              {settings.mcp.tokenSet ? t('Remplacer le jeton') : t('Générer un jeton')}
            </button>
            {settings.mcp.tokenSet && (
              <button type="button" disabled={busy} onClick={() => setConfirming('revoke')} className="btn btn-secondary text-2xs">
                {t('Révoquer')}
              </button>
            )}
          </div>
          {token && (
            <div className="grid gap-1.5">
              <p className="text-2xs text-warning">
                {t('Copie-le maintenant dans le .env de Hermes, en {variable} : il ne sera plus affiché.', { variable: TOKEN_VARIABLE })}
              </p>
              <div className="flex gap-2">
                <input readOnly value={token} onFocus={(event) => event.target.select()} aria-label={t('Nouveau jeton')} className="field min-w-0 flex-1 font-mono text-2xs" />
                <button type="button" onClick={() => void navigator.clipboard.writeText(token)} className="btn btn-secondary text-2xs">
                  {t('Copier')}
                </button>
              </div>
            </div>
          )}
          <div className="grid gap-1">
            <span className="text-2xs text-ink-2">{t('Dans la configuration de Hermes (config.yaml), le jeton lu depuis son .env')}</span>
            <pre className="overflow-x-auto rounded-control border border-rule bg-night px-3 py-2 text-2xs text-ink-2">{snippet}</pre>
          </div>
        </div>
      </section>

      <RouteSection
        title={t('Analyses de graphique')}
        intro={t("La bulle IA, en bas à droite du graphique, envoie chaque question, avec le graphique affiché, à une route webhook de Hermes. Hermes lit les bougies, les indicateurs et les tracés par MCP, puis écrit son analyse et ses tracés dans le poste.")}
        check={{ label: t('Envoyer les questions de la bulle IA à Hermes'), hint: t('Route avec modèle et la compétence flight-desk-analyst.') }}
        placeholder={`${HERMES_WEBHOOKS}/flight-desk-analyst`}
        stored={settings.analyses}
        form={form.analyses}
        onEdit={(change) => edit({ analyses: { ...form.analyses, ...change } })}
      />

      {LAB_ENABLED && (
        <RouteSection
          title={t('Labo')}
          intro={t('Dans la vue Labo, Hermes trade seul sur l’historique réel, sur un registre simulé qui n’atteint aucun courtier. À chaque tour, le moteur le prévient par cette route ; il lit et agit par MCP (outils lab_*), puis rend la main avec lab_end_turn.')}
          check={{ label: t('Prévenir Hermes à chaque tour du labo'), hint: t('Route avec modèle et la compétence flight-desk-trader. Un tour = un appel au modèle.') }}
          placeholder={`${HERMES_WEBHOOKS}/flight-desk-trader`}
          stored={settings.trader}
          form={form.trader}
          onEdit={(change) => edit({ trader: { ...form.trader, ...change } })}
        />
      )}

      <RouteSection
        title={t("Bilan d'observation")}
        intro={t("À la fin d'un mois d'observation, le moteur demande une fois son bilan à une route webhook de Hermes, qui lit la période par MCP et l'écrit en note de coaching. Rien n'y part pour chaque trade.")}
        check={{ label: t("Demander le bilan à Hermes en fin d'observation"), hint: t('Route avec modèle, distincte de celle des alertes.') }}
        placeholder={`${HERMES_WEBHOOKS}/flight-desk-coach`}
        stored={settings.reviews}
        form={form.reviews}
        onEdit={(change) => edit({ reviews: { ...form.reviews, ...change } })}
      />

      <div className="flex items-baseline gap-3 border-t border-rule pt-4">
        <button type="submit" disabled={busy} className="btn btn-primary">
          {t('Enregistrer')}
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
                {t('Annuler')}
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
