import { useContext, useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import { deleteJson, errorText, getJson, postJson, putJson } from '../api.ts';
import { Source, StepSaves } from './DataSourcesForm.tsx';

const POLL_MS = 5_000;
const ANTHROPIC_KEYS = 'https://platform.claude.com/keys/api-keys';
const PLAN_CREDITS = 'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers';

// The desk run whole by Docker Compose (docker-compose.yml): the paper account's IBKR login and Hermes' keys are given
// here. Its status stays null without it (the engine has no such route) and until read; read again while Hermes takes
// new keys, or IBKR a login.
export function useStack() {
  const [status, setStatus] = useState<StackStatus | null>(null);
  const read = () => getJson<StackStatus>(API.stackSettings).then(setStatus, () => undefined);
  // Read again as the page comes back to the front: a login may have been taken meanwhile.
  useEffect(() => {
    const again = () => void read();
    again();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  const applying = status?.hermes.state === 'applying' || status?.ibkr.state === 'applying';
  useEffect(() => {
    if (!applying) return;
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [applying]);
  const taken = (answer: Promise<StackStatus>) => answer.then(setStatus, (failure: unknown) => Promise.reject(new Error(errorText(failure))));
  return {
    status,
    send: (url: string, change: IbkrLoginChange | HermesKeysChange) => taken(putJson<StackStatus>(url, change)),
    retryLogin: () => taken(postJson<StackStatus>(API.stackIbkr, {})),
    forgetLogin: () => taken(deleteJson<StackStatus>(API.stackIbkr)),
  };
}
type Stack = ReturnType<typeof useStack>;

const ignore = () => undefined;

// The paper account's login: IB Gateway waits for it, then logs in on its own and again each day.
// Not taken, it is kept: tried again as it is, changed or taken off. The setup asks for it again at once.
export function IbkrLoginCard({ stack: { status, send, retryLogin, forgetLogin } }: { stack: Stack }) {
  const inSetup = useContext(StepSaves) !== null;
  if (!status) return null;
  const { ibkr } = status;
  const failed = ibkr.state === 'failed';
  const kept = ibkr.configured && !(failed && inSetup);
  return (
    <Source
      title="IBKR demo account"
      adds="The login of your demo account, never the live one’s. IB Gateway logs in by itself within a minute or two, then every day."
      note="IBKR calls it your paper trading account."
      free={kept && ibkr.login ? t('Username: {login}', { login: ibkr.login }) : undefined}
      configured={kept}
      state={ibkr.state === 'applying' ? 'Logging in, a minute or two…' : failed ? 'Not logged in' : null}
      given="Saved"
      fields={[
        { name: 'login', label: 'Username', shown: true },
        { name: 'password', label: 'Password', asTyped: true },
      ]}
      changeLabel="Change"
      action="Log in"
      needed
      failure={ibkr.error}
      onSave={(values) => send(API.stackIbkr, { login: values.login!, password: values.password! }).then(() => false)}
      onRetry={failed ? retryLogin : undefined}
      onRemove={forgetLogin}
      onFail={ignore}
    />
  );
}

const KEY_ADDS = 'Claude does Hermes’ thinking. Anthropic bills what he uses to your account. Hermes then restarts, which takes a few minutes.';
// Hermes' Claude key: applied by running its setup again, then restarting it.
export function HermesKeysCards({ stack: { status, send }, title = 'Claude API key', adds = KEY_ADDS, label = 'API key' }: { stack: Stack; title?: string; adds?: string; label?: string }) {
  if (!status) return null;
  const { hermes } = status;
  let state: string | null = null;
  if (hermes.state === 'applying') state = 'Hermes is restarting, a few minutes…';
  else if (hermes.state === 'failed') state = 'Failed';
  return (
    <Source
      title={title}
      adds={adds}
      free={hermes.otherModel ? t('Current model: {model}', { model: hermes.otherModel }) : undefined}
      where={ANTHROPIC_KEYS}
      note={
        <>
          On a Claude Max, Ultra or Team plan?{' '}
          <a href={PLAN_CREDITS} target="_blank" rel="noreferrer" className="text-set underline">
            Claim your monthly API credits
          </a>
        </>
      }
      configured={hermes.configured}
      state={state}
      fields={[{ name: 'key', label }]}
      failure={hermes.error}
      onSave={(values) => send(API.stackHermes, { anthropicKey: values.key! })}
      onFail={ignore}
    />
  );
}
