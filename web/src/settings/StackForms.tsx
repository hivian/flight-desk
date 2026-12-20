import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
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
export type Stack = ReturnType<typeof useStack>;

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
      fromEnv={false}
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

// Hermes' model key and, if wanted, its Discord: applied by running its setup again, then restarting it.
export function HermesKeysCards({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  const { hermes } = status;
  let state: string | null = null;
  if (hermes.state === 'applying') state = t('Hermes les prend… quelques minutes');
  else if (hermes.state === 'failed') state = t('Échec');
  return (
    <div className="grid gap-3">
      <div className="grid gap-4 desk:grid-cols-2">
        <Source
          title={t('Clé Anthropic')}
          adds={t('Le modèle de Hermes, Claude, payé à l’usage sur ton compte Anthropic. Hermes la prend en quelques minutes : sa configuration tourne à nouveau, puis il redémarre.')}
          where="https://console.anthropic.com/settings/keys"
          configured={hermes.configured}
          fromEnv={false}
          state={state}
          fields={[{ name: 'key', label: t('Clé d’API') }]}
          onSave={(values) => send(API.stackHermes, { anthropicKey: values.key! })}
          onFail={ignore}
        />
        <Source
          title={t('Discord (facultatif)')}
          adds={t('Hermes sur ton téléphone : ses analyses et ses propositions dans un salon, et tu lui écris là-bas. Les alertes y vont aussi, une fois allumées dans Réglages › Notifications.')}
          where={`${HERMES_GUIDE}#discord`}
          whereLabel={t('Créer le bot')}
          configured={hermes.discord}
          fromEnv={false}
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
      {hermes.state === 'failed' && hermes.error && (
        <p role="alert" className="text-2xs text-critical-ink">
          {hermes.error}
        </p>
      )}
    </div>
  );
}
