import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { MailStatus } from '../../../shared/schemas.ts';
import { deleteJson, errorText, postJson, putJson } from '../api.ts';
import { useEngineData } from '../use-engine.ts';
import { Source } from './DataSourcesForm.tsx';

// The alerts by mail: an SMTP account (the trader's mailbox, or a provider's), given here, its password never shown
// again; a mail to try it.
export function MailForm() {
  const { data: status, error, set, fail } = useEngineData<MailStatus>(API.mailSettings);
  const [trial, setTrial] = useState<{ busy: boolean; result: string | null; failed: boolean }>({ busy: false, result: null, failed: false });
  const reject = (failure: unknown) => Promise.reject(new Error(errorText(failure)));
  if (error) return <p className="text-sm text-critical-ink">{error}</p>;
  if (!status) return <p className="text-sm text-muted">Loading…</p>;
  const tryIt = () => {
    setTrial({ busy: true, result: null, failed: false });
    postJson(API.mailTest, {}).then(
      () => setTrial({ busy: false, result: t('Test email sent to {to}.', { to: status.to ?? '' }), failed: false }),
      (failure: unknown) => setTrial({ busy: false, result: errorText(failure), failed: true }),
    );
  };
  return (
    <div className="grid content-start gap-2">
      <Source
        title="Alerts by email"
        adds="Through your mailbox’s SMTP server (Gmail, Outlook… with an app password) or a sending service’s. Port 587 or 465, always encrypted."
        free={status.configured ? t('To {to}, through {host}:{port}.', { to: status.to ?? '', host: status.host ?? '', port: status.port ?? '' }) : undefined}
        configured={status.configured}
        state={null}
        fields={[
          { name: 'host', label: 'SMTP server', shown: true },
          { name: 'port', label: 'Port', shown: true },
          { name: 'user', label: 'Username', shown: true },
          { name: 'password', label: 'Password', asTyped: true },
          { name: 'from', label: 'Sender', shown: true },
          { name: 'to', label: 'Recipient', shown: true },
        ]}
        changeLabel="Change"
        onSave={(values) => putJson<MailStatus>(API.mailSettings, values).then(set, reject)}
        onRemove={() => deleteJson<MailStatus>(API.mailSettings).then(set, reject)}
        onFail={fail}
      />
      {status.configured && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={trial.busy} className="btn btn-secondary btn-sm" onClick={tryIt}>
            {trial.busy ? 'Sending…' : 'Send a test email'}
          </button>
          {trial.result && (
            <span role={trial.failed ? 'alert' : 'status'} className={`text-2xs ${trial.failed ? 'text-critical-ink' : 'text-good-ink'}`}>
              {trial.result}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
