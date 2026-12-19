import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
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
  if (!status) return <p className="text-sm text-muted">{t('Chargement…')}</p>;
  const tryIt = () => {
    setTrial({ busy: true, result: null, failed: false });
    postJson(API.mailTest, {}).then(
      () => setTrial({ busy: false, result: t('Mail d’essai envoyé à {to}.', { to: status.to ?? '' }), failed: false }),
      (failure: unknown) => setTrial({ busy: false, result: errorText(failure), failed: true }),
    );
  };
  return (
    <div className="grid content-start gap-2">
      <Source
        title={t('Alertes par mail')}
        adds={t('Chaque alerte part aussi par mail, avec ton compte SMTP : celui de ta boîte (Gmail, Outlook… avec un mot de passe d’application) ou d’un service d’envoi. Port 587 ou 465 : la connexion est toujours chiffrée.')}
        free={status.configured ? t('Vers {to}, par {host}:{port}.', { to: status.to ?? '', host: status.host ?? '', port: status.port ?? '' }) : undefined}
        configured={status.configured}
        fromEnv={false}
        state={null}
        fields={[
          { name: 'host', label: t('Serveur SMTP'), shown: true },
          { name: 'port', label: t('Port'), shown: true },
          { name: 'user', label: t('Identifiant'), shown: true },
          { name: 'password', label: t('Mot de passe'), asTyped: true },
          { name: 'from', label: t('Expéditeur'), shown: true },
          { name: 'to', label: t('Destinataire'), shown: true },
        ]}
        changeLabel={t('Changer')}
        onSave={(values) => putJson<MailStatus>(API.mailSettings, values).then(set, reject)}
        onRemove={() => deleteJson<MailStatus>(API.mailSettings).then(set, reject)}
        onFail={fail}
      />
      {status.configured && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={trial.busy} className="btn btn-secondary btn-sm" onClick={tryIt}>
            {trial.busy ? t('Envoi…') : t('Envoyer un mail d’essai')}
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
