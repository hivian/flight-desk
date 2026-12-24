import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import type { HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { Source } from './DataSourcesForm.tsx';

const POLL_MS = 5_000;
const ANTHROPIC_KEYS = 'https://platform.claude.com/keys/api-keys';
const PLAN_CREDITS = 'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers';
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
      title={t('Compte démo IBKR (paper trading)')}
      adds={t('Les identifiants de ton compte démo, jamais ceux du compte réel. IB Gateway s’y connecte seul, en une minute ou deux, puis chaque jour. Au compte réel, tu te connectes toi-même dans la fenêtre d’IB Gateway, depuis le menu du compte.')}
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

// Hermes' Claude key and, if wanted, its Discord: applied by running its setup again, then restarting it.
export function HermesKeysCards({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  const { hermes } = status;
  let state: string | null = null;
  if (hermes.state === 'applying') state = t('Hermes redémarre, quelques minutes…');
  else if (hermes.state === 'failed') state = t('Échec');
  return (
    <div className="grid gap-3">
      <div className="grid gap-4 desk:grid-cols-2">
        <Source
          title={t('Clé API Claude')}
          adds={t('Claude fait réfléchir Hermes. L’usage est facturé par Anthropic à ton compte. Hermes redémarre ensuite, en quelques minutes.')}
          free={hermes.otherModel ? t('Modèle actuel : {model}', { model: hermes.otherModel }) : undefined}
          where={ANTHROPIC_KEYS}
          note={
            <>
              {t('Abonné Claude Max, Ultra ou Team ?')}{' '}
              <a href={PLAN_CREDITS} target="_blank" rel="noreferrer" className="text-set underline">
                {t('Active tes crédits API du mois')}
              </a>
            </>
          }
          configured={hermes.configured}
          state={state}
          fields={[{ name: 'key', label: t('Clé d’API') }]}
          onSave={(values) => send(API.stackHermes, { anthropicKey: values.key! })}
          onFail={ignore}
        />
        <Source
          title={t('Discord (facultatif)')}
          adds={t('Hermes poste ses analyses et ses propositions dans un salon Discord, et tu peux lui écrire là-bas. Les alertes se règlent dans Notifications.')}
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
      {hermes.state === 'failed' && hermes.error && (
        <p role="alert" className="text-2xs text-critical-ink">
          {hermes.error}
        </p>
      )}
    </div>
  );
}
