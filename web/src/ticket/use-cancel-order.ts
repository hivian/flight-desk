import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/i18n.ts';
import type { WorkingOrder } from '../../../shared/schemas.ts';
import { deleteJson, errorText } from '../api.ts';

// An order cancelled from a list: the one being asked about (CancelOrderDialog), then how it went.
export function useCancelOrder() {
  const [asking, setAsking] = useState<WorkingOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);
  const cancel = (order: WorkingOrder) => {
    setBusy(true);
    setOutcome(null);
    deleteJson(`${API.orders}/${encodeURIComponent(order.id)}`)
      .then(
        () => setOutcome({ ok: true, message: t('Ordre annulé.') }),
        (failure: unknown) => setOutcome({ ok: false, message: errorText(failure) }),
      )
      .finally(() => setBusy(false));
  };
  return { asking, setAsking, busy, cancel, outcome, setOutcome };
}
