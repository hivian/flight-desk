import { deskTimeZone } from '../../../shared/time.ts';

// What every MCP tool answers with: JSON the model reads, its timestamps as dates in the desk's zone (the trader's clock: the model
// quotes them as they are and does not compute with epoch milliseconds), a refusal flagged as an error.
export const DESK_CLOCK = new Intl.DateTimeFormat('sv-SE', { timeZone: deskTimeZone, dateStyle: 'short', timeStyle: 'short' });
// The fields that hold a timestamp, by name. The tools' payloads are plain objects, so the name is what tells; every
// field ending in At, Time, or naming a bar or a clock belongs here.
const TIMESTAMP_KEYS: ReadonlySet<string> = new Set(['openedAt', 'closedAt', 'executedAt', 'submittedAt', 'decidedAt', 'reviewedAt', 'writtenAt', 'proposedAt', 'sentAt', 'snapshotAt', 'updatedAt', 'at', 'since', 'until', 'time', 'clock', 'clockStart', 'clockEnd', 'placedAt', 'filledAt', 'startTime', 'createdAt', 'endedAt', 'closeAt', 'endTime', 'strategyWrittenAt', 'lastBar', 'answeredAt', 'requestedAt', 'harvestedAt', 'turnOpenedAt', 'lastCallAt']);
export const readable = (data: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: JSON.stringify(data, (key, value: unknown) => (typeof value === 'number' && TIMESTAMP_KEYS.has(key) ? DESK_CLOCK.format(value) : value)),
    },
  ],
});
export const refusal = (message: string) => ({ ...readable({ error: message }), isError: true });

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
export const WRITE_ONCE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
