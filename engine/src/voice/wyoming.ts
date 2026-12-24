import { connect, type Socket } from 'node:net';

// Wyoming, the protocol of the speech servers (Canary for the ears, Pocket TTS for the voice): an event is a
// JSON line, its data in JSON after it when `data_length` says so, then its binary payload (`payload_length`).
type WyomingEvent = { type: string; data: Record<string, unknown>; payload: Buffer | null };

export function encodeEvent(type: string, data?: Record<string, unknown>, payload?: Buffer): Buffer {
  const body = data ? Buffer.from(JSON.stringify(data)) : null;
  const header = { type, ...(body ? { data_length: body.length } : {}), ...(payload ? { payload_length: payload.length } : {}) };
  return Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), ...(body ? [body] : []), ...(payload ? [payload] : [])]);
}

// Events out of a byte stream cut anywhere: each chunk in, the events it completes out.
export function eventReader(): (chunk: Buffer) => WyomingEvent[] {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    const events: WyomingEvent[] = [];
    for (;;) {
      const end = pending.indexOf(0x0a);
      if (end < 0) return events;
      const header = JSON.parse(pending.subarray(0, end).toString('utf8')) as { type: string; data?: Record<string, unknown>; data_length?: number; payload_length?: number };
      const dataLength = header.data_length ?? 0;
      const payloadLength = header.payload_length ?? 0;
      const size = end + 1 + dataLength + payloadLength;
      if (pending.length < size) return events;
      const data = dataLength > 0 ? (JSON.parse(pending.subarray(end + 1, end + 1 + dataLength).toString('utf8')) as Record<string, unknown>) : {};
      events.push({ type: header.type, data: { ...header.data, ...data }, payload: payloadLength > 0 ? Buffer.from(pending.subarray(end + 1 + dataLength, size)) : null });
      pending = pending.subarray(size);
    }
  };
}

export type WyomingAddress = { host: string; port: number };

// Whether a speech server is there at all: it takes a connection.
const LISTENS_MS = 1_000;
export const listens = ({ host, port }: WyomingAddress): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: LISTENS_MS });
    const end = (up: boolean) => () => {
      socket.destroy();
      resolve(up);
    };
    socket.once('connect', end(true)).once('error', end(false)).once('timeout', end(false));
  });

// One connection: events sent as they come, events read in order until the caller has what it waits for.
export function wyoming({ host, port }: WyomingAddress, signal: AbortSignal) {
  const socket: Socket = connect({ host, port });
  const read = eventReader();
  const queue: WyomingEvent[] = [];
  let failure: Error | null = null;
  let wake: (() => void) | null = null;
  const nudge = () => {
    wake?.();
    wake = null;
  };
  socket.on('data', (chunk: Buffer) => {
    queue.push(...read(chunk));
    nudge();
  });
  socket.on('error', (error) => {
    failure = error;
    nudge();
  });
  socket.on('close', () => {
    failure ??= new Error(`Wyoming ${host}:${port} closed the connection.`);
    nudge();
  });
  const abort = () => socket.destroy();
  signal.addEventListener('abort', abort, { once: true });
  return {
    send: (type: string, data?: Record<string, unknown>, payload?: Buffer) => void socket.write(encodeEvent(type, data, payload)),
    async next(): Promise<WyomingEvent> {
      while (queue.length === 0) {
        if (failure) throw failure;
        await new Promise<void>((resolve) => (wake = resolve));
      }
      return queue.shift()!;
    },
    close: () => {
      signal.removeEventListener('abort', abort);
      socket.destroy();
    },
  };
}
