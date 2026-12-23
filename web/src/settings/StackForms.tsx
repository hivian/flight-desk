import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import { ANTHROPIC, MODEL_PROVIDERS, modelProvider } from '../../../shared/model-providers.ts';
import type { HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { Source } from './DataSourcesForm.tsx';

const POLL_MS = 5_000;
const HERMES_GUIDE = 'https://github.com/hivian/flight-desk/blob/main/docs/HERMES.md';

// The desk run whole by Docker Compose (docker-compose.yml): the paper account's IBKR login and Hermes' keys are given
// here. Its status stays null without it (the engine has no such route) and until read; read again while Hermes takes
// new keys.
export function useStack() {
  const [status, setStatus] = useState<StackStatus | null>(null);
  const read = () => getJson<StackStatus>(API.stackSettings).then(setStatus, () => undefined);
  useEffect(() => void read(), []);
  const applying = status?.hermes.state === 'applying';
  useEffect(() => {
    if (!applying) return;
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [applying]);
  const send = (url: string, change: IbkrLoginChange | HermesKeysChange) =>
    putJson<StackStatus>(url, change).then(setStatus, (failure: unknown) => Promise.reject(new Error(errorText(failure))));
  return { status, send };
}
type Stack = ReturnType<typeof useStack>;

const ignore = () => undefined;

// The paper account's login: IB Gateway waits for it, then logs in on its own and again each day.
export function IbkrLoginCard({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  return (
    <Source
      title={t('Compte papier IBKR')}
      adds={t('L’identifiant et le mot de passe de ton compte papier, pas ceux du compte réel : IB Gateway s’y connecte seul, en une minute ou deux, puis chaque jour. Le compte réel s’ouvre depuis le menu du compte, dans la fenêtre d’IB Gateway.')}
      free={status.ibkr.login ? t('Identifiant : {login}', { login: status.ibkr.login }) : undefined}
      configured={status.ibkr.configured}
      state={null}
      fields={[
        { name: 'login', label: t('Identifiant'), shown: true },
        { name: 'password', label: t('Mot de passe'), asTyped: true },
      ]}
      changeLabel={t('Changer')}
      onSave={(values) => send(API.stackIbkr, { login: values.login!, password: values.password! })}
      onFail={ignore}
    />
  );
}

const signIn = (provider: string) => `docker compose exec hermes hermes auth add ${provider}`;
// What the chosen provider asks for: on Anthropic a key alone, each task keeping its own Claude model.
function modelFields(values: Record<string, string>) {
  const chosen = modelProvider(values.provider ?? ANTHROPIC)!;
  const options = MODEL_PROVIDERS.map(({ id, name, key, where }) => {
    let hint;
    if (where) {
      hint = (
        <a key={id} href={where} target="_blank" rel="noreferrer" className="text-2xs text-set underline">
          {t('Créer une clé')}
        </a>
      );
    } else if (key === 'none') hint = <p key={id} className="text-2xs text-muted">{t('Sans clé : tu te connectes avec ton compte, par une commande affichée une fois enregistré.')}</p>;
    return { value: id, label: name, hint };
  });
  return [
    { name: 'provider', label: t('Fournisseur'), options },
    ...(chosen.id === ANTHROPIC ? [] : [{ name: 'model', label: t('Modèle, tel que le fournisseur l’écrit'), shown: true }]),
    ...(chosen.address ? [{ name: 'url', label: t('Adresse du serveur (http://host.docker.internal:11434/v1 pour Ollama)'), shown: true }] : []),
    ...(chosen.key === 'none' ? [] : [{ name: 'key', label: chosen.key === 'optional' ? t('Clé d’API (si le serveur en demande une)') : t('Clé d’API'), optional: chosen.key === 'optional' }]),
  ];
}

// Hermes' model and, if wanted, its Discord: applied by running its setup again, then restarting it.
export function HermesKeysCards({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  const { hermes } = status;
  const using = hermes.provider === null ? undefined : modelProvider(hermes.provider);
  let state: string | null = null;
  if (hermes.state === 'applying') state = t('Hermes les prend… quelques minutes');
  else if (hermes.state === 'failed') state = t('Échec');
  return (
    <div className="grid gap-3">
      <div className="grid gap-4 desk:grid-cols-2">
        <Source
          title={t('Modèle de Hermes')}
          adds={t('L’IA derrière Hermes, payée à l’usage chez le fournisseur de ton choix. Hermes est réglé et essayé sur Claude, le choix par défaut. Le changement prend quelques minutes : sa configuration tourne à nouveau, puis il redémarre.')}
          free={using && [using.name, hermes.model].filter(Boolean).join(' · ')}
          configured={hermes.configured}
          state={state}
          fields={modelFields}
          changeLabel={t('Changer')}
          onSave={({ provider, model, key, url }) => send(API.stackHermes, { model: { provider: provider!, model: model || undefined, key: key || undefined, url: url || undefined } })}
          onFail={ignore}
        />
        <Source
          title={t('Discord (facultatif)')}
          adds={t('Hermes sur ton téléphone : ses analyses et ses propositions dans un salon, et tu lui écris là-bas. Les alertes y vont aussi, une fois allumées dans Réglages › Notifications.')}
          where={`${HERMES_GUIDE}#discord`}
          whereLabel={t('Créer le bot')}
          configured={hermes.discord}
          state={null}
          fields={[
            { name: 'token', label: t('Jeton du bot') },
            { name: 'users', label: t('Ton identifiant Discord (plusieurs : séparés par des virgules)'), shown: true },
            { name: 'channel', label: t('Identifiant du salon'), shown: true },
          ]}
          changeLabel={t('Changer')}
          onSave={(values) => send(API.stackHermes, { discord: { token: values.token!, users: values.users!, channel: values.channel! } })}
          onRemove={() => send(API.stackHermes, { discord: null })}
          onFail={ignore}
        />
      </div>
      {using?.key === 'none' && hermes.state === 'ready' && (
        <p className="text-2xs text-ink-2">
          {t('Hermes se connecte avec ton compte {provider} : lance cette commande une fois, sur la machine du poste, et suis ce qu’elle affiche.', { provider: using.name })}
          <code className="mt-1 block font-mono text-ink">{signIn(using.id)}</code>
        </p>
      )}
      {hermes.state === 'failed' && hermes.error && (
        <p role="alert" className="text-2xs text-critical-ink">
          {hermes.error}
        </p>
      )}
    </div>
  );
}
