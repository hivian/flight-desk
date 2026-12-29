import { useState } from 'react';
import { SIDE_COPY } from '../../../shared/copy.ts';
import { OrderRequest as OrderRequestSchema, SimpleOrderRequest, type OrderPlaced, type OrderRequest } from '../../../shared/schemas.ts';
import { API } from '../../../shared/api.ts';
import { ApiError, postJson } from '../api.ts';
import { t } from '../../../shared/text.ts';

// A bracket from a plan, or an order alone.
export type AnyOrderRequest = OrderRequest | SimpleOrderRequest;
type OrderDraft = Omit<OrderRequest, 'clientOrderId'> | Omit<SimpleOrderRequest, 'clientOrderId'>;
const AnyOrderSchema = SimpleOrderRequest.or(OrderRequestSchema);
export const isSimple = (request: AnyOrderRequest): request is SimpleOrderRequest => 'kind' in request && request.kind === 'simple';

type SubmissionStatus =
  | { kind: 'idle' }
  | { kind: 'sending'; request: AnyOrderRequest }
  | { kind: 'sent'; symbol: string; message: string; warning?: string }
  | { kind: 'rejected'; message: string }
  | { kind: 'unknown'; message: string; request: AnyOrderRequest };

const FIRST_SERVER_ERROR = 500;
// Longer than the engine's own wait on the broker, so a slow broker still answers before the page gives up.
const ORDER_TIMEOUT_MS = 60_000;
const PENDING_KEY = 'flight-desk.pending-order';
const NO_ANSWER = 'No answer from the engine: the order may have been sent.';
const INTERRUPTED = 'Interrupted before the engine answered: the order may have been sent.';

// An order whose outcome is unknown outlives a reload: sending it again under a new key could place it twice.
function readPending(): AnyOrderRequest | null {
  try {
    const parsed = AnyOrderSchema.safeParse(JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null'));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writePending(request: AnyOrderRequest | null): void {
  try {
    if (request) localStorage.setItem(PENDING_KEY, JSON.stringify(request));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage refused (private browsing): the order stays frozen until the page closes.
  }
}

export function failureStatus(failure: unknown, request: AnyOrderRequest): SubmissionStatus {
  if (failure instanceof ApiError && failure.status < FIRST_SERVER_ERROR) return { kind: 'rejected', message: failure.message };
  return { kind: 'unknown', message: failure instanceof ApiError ? failure.message : NO_ANSWER, request };
}

export type OrderSubmission = ReturnType<typeof useOrderSubmission>;

export function useOrderSubmission() {
  const [status, setStatus] = useState<SubmissionStatus>(() => {
    const request = readPending();
    return request ? { kind: 'unknown', message: INTERRUPTED, request } : { kind: 'idle' };
  });
  const busy = status.kind === 'sending' || status.kind === 'unknown';

  // A resend refused (halted, disconnected, the market moved, the other account) leaves the first attempt's fate as
  // unknown as before: the order stays here, to resend or abandon.
  async function post(request: AnyOrderRequest, resending = false): Promise<boolean> {
    writePending(request);
    setStatus({ kind: 'sending', request });
    try {
      const placed = await postJson<OrderPlaced>(API.orders, request, AbortSignal.timeout(ORDER_TIMEOUT_MS));
      writePending(null);
      const sent = isSimple(request) ? 'Order sent' : SIDE_COPY[request.side].sent;
      setStatus({
        kind: 'sent',
        symbol: request.symbol,
        message: placed.replayed
          ? t('{sent}: order {id}, already recorded, no duplicate.', { sent, id: placed.brokerOrderId })
          : t('{sent}: order {id}.', { sent, id: placed.brokerOrderId }),
        warning: placed.journalWarning,
      });
      return true;
    } catch (failure) {
      const outcome = failureStatus(failure, request);
      // Refused for good by the broker, it is known not to be there: nothing left to resend.
      if (resending && outcome.kind === 'rejected' && !(failure instanceof ApiError && failure.body.notPlaced)) {
        setStatus({ kind: 'unknown', message: outcome.message, request });
        return false;
      }
      if (outcome.kind !== 'unknown') writePending(null);
      setStatus(outcome);
      return false;
    }
  }

  return {
    status,
    busy,
    send: (draft: OrderDraft) => (busy ? Promise.resolve(false) : post({ ...draft, clientOrderId: crypto.randomUUID() })),
    resend: () => (status.kind === 'unknown' ? post(status.request, true) : Promise.resolve(false)),
    abandon: () => {
      writePending(null);
      setStatus({ kind: 'idle' });
    },
    dismiss: () => setStatus((current) => (current.kind === 'sent' || current.kind === 'rejected' ? { kind: 'idle' } : current)),
  };
}
