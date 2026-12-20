// The Docker Engine API through a socket proxy that allows reading containers and restarting them, nothing else
// (docker-compose.yml: docker-proxy): the engine run in a container reads the live gateway's log and restarts it, as it
// does with the docker command line on the machine, and restarts the gateways and Hermes when the page gives them new
// credentials.
import { SECOND_MS } from '../../../shared/time.ts';
const SPAN = /^(\d+)([smh])$/;
const SPAN_SECONDS = { s: 1, m: 60, h: 3600 } as const;
// A container's log, without a terminal, comes in frames: one byte for the stream (0 to 2), three zero bytes, the size
// on four bytes, then that many bytes.
const FRAME_HEADER = 8;

export function demuxLog(raw: Buffer): string {
  const parts: Buffer[] = [];
  let at = 0;
  while (at + FRAME_HEADER <= raw.length) {
    const stream = raw[at];
    if (stream === undefined || stream > 2 || raw[at + 1] !== 0 || raw[at + 2] !== 0 || raw[at + 3] !== 0) return raw.toString('utf8');
    const size = raw.readUInt32BE(at + 4);
    parts.push(raw.subarray(at + FRAME_HEADER, at + FRAME_HEADER + size));
    at += FRAME_HEADER + size;
  }
  return at === raw.length ? Buffer.concat(parts).toString('utf8') : raw.toString('utf8');
}

export type ContainerState = { status: string; exitCode: number };
const EXITED = /^Exited \((-?\d+)\)/;

export function createDockerApi(base: string, now: () => number = Date.now, request: typeof fetch = fetch) {
  const url = (path: string) => new URL(path, base.endsWith('/') ? base : `${base}/`);
  const call = async (method: 'GET' | 'POST', path: string) => {
    const response = await request(url(path), { method });
    if (!response.ok) throw new Error(`Docker ${method} ${path}: ${response.status} ${(await response.text()).trim()}`);
    return response;
  };
  const name = (container: string) => encodeURIComponent(container);
  const api = {
    // `since`: a span back from now (30s, 10m, 1h), as the command line takes it.
    async logs(container: string, since?: string): Promise<string> {
      const span = since === undefined ? null : SPAN.exec(since);
      if (since !== undefined && !span) throw new Error(`Docker logs: span « ${since} » not understood`);
      const from = span ? `&since=${Math.floor(now() / SECOND_MS) - Number(span[1]) * SPAN_SECONDS[span[2] as keyof typeof SPAN_SECONDS]}` : '';
      return demuxLog(Buffer.from(await (await call('GET', `containers/${name(container)}/logs?stdout=1&stderr=1${from}`)).arrayBuffer()));
    },
    // Restarted, or started when it had stopped.
    async restart(container: string, seconds?: number): Promise<void> {
      await call('POST', `containers/${name(container)}/restart${seconds === undefined ? '' : `?t=${seconds}`}`);
    },
    // From the list of containers, filtered on this one: a container's own /json would carry its whole environment,
    // and the proxy refuses it (deploy/docker-api-proxy.cfg). The exit code is in its status (« Exited (1) 3 seconds ago »).
    async state(container: string): Promise<ContainerState> {
      const filters = encodeURIComponent(JSON.stringify({ name: [`^/${container}$`] }));
      const [found] = (await (await call('GET', `containers/json?all=1&filters=${filters}`)).json()) as { State: string; Status: string }[];
      if (!found) throw new Error(`Docker: no container ${container}`);
      return { status: found.State, exitCode: Number(EXITED.exec(found.Status)?.[1] ?? 0) };
    },
    // The docker command line's `logs [--since SPAN] NAME` and `restart [-t SECONDS] NAME`, the two the engine runs.
    async cli(...args: string[]): Promise<string> {
      const [command, ...rest] = args;
      const container = rest.at(-1);
      const option = rest.length === 3 ? rest[1] : undefined;
      if (!container || (rest.length !== 1 && rest.length !== 3)) throw new Error(`docker ${args.join(' ')}: not supported`);
      if (command === 'logs' && (rest.length === 1 || rest[0] === '--since')) return api.logs(container, option);
      if (command === 'restart' && (rest.length === 1 || rest[0] === '-t')) {
        await api.restart(container, option === undefined ? undefined : Number(option));
        return '';
      }
      throw new Error(`docker ${args.join(' ')}: not supported`);
    },
  };
  return api;
}
export type DockerApi = ReturnType<typeof createDockerApi>;
