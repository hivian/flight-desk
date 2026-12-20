import { describe, expect, it } from 'vitest';
import { createDockerApi, demuxLog } from './docker-api.ts';

const frame = (stream: number, text: string) => {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};

describe('demuxLog', () => {
  it('joins the frames of both streams, in order', () => {
    expect(demuxLog(Buffer.concat([frame(1, 'a\n'), frame(2, 'b\n'), frame(1, 'c')]))).toBe('a\nb\nc');
  });

  it('takes a log without frames (a container with a terminal) as it is', () => {
    expect(demuxLog(Buffer.from('2026-12-19 08:00:00:000 IBC: started\n'))).toBe('2026-12-19 08:00:00:000 IBC: started\n');
  });
});

describe('createDockerApi', () => {
  const NOW = Date.UTC(2026, 11, 19, 8);
  const calls: { method: string; url: string }[] = [];
  const answer = (body: BodyInit, status = 200) => new Response(body, { status });
  const api = (respond: (url: string) => Response = () => answer('')) =>
    createDockerApi('http://docker-proxy:2375', () => NOW, async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({ method: init?.method ?? 'GET', url });
      return respond(url);
    });

  it('runs the two commands the engine gives the docker command line', async () => {
    calls.length = 0;
    const docker = api((url) => answer(url.includes('/logs') ? frame(1, 'log') : ''));
    expect(await docker.cli('logs', '--since', '1h', 'ib-gateway-live')).toBe('log');
    expect(await docker.cli('logs', 'ib-gateway-live')).toBe('log');
    expect(await docker.cli('restart', '-t', '5', 'ib-gateway-live')).toBe('');
    expect(await docker.cli('restart', 'ib-gateway-live')).toBe('');
    expect(calls).toEqual([
      { method: 'GET', url: `http://docker-proxy:2375/containers/ib-gateway-live/logs?stdout=1&stderr=1&since=${NOW / 1000 - 3600}` },
      { method: 'GET', url: 'http://docker-proxy:2375/containers/ib-gateway-live/logs?stdout=1&stderr=1' },
      { method: 'POST', url: 'http://docker-proxy:2375/containers/ib-gateway-live/restart?t=5' },
      { method: 'POST', url: 'http://docker-proxy:2375/containers/ib-gateway-live/restart' },
    ]);
  });

  it('refuses what it does not run, and says why a call failed', async () => {
    await expect(api().cli('rm', '-f', 'x', 'ib-gateway')).rejects.toThrow('not supported');
    await expect(api().cli('logs', '--since', 'yesterday', 'ib-gateway')).rejects.toThrow('not understood');
    await expect(api(() => answer('{"message":"Forbidden"}', 403)).restart('ib-gateway')).rejects.toThrow('403');
  });

  it('reads a container’s state from the list filtered on its name, never from its own /json', async () => {
    const asked: string[] = [];
    const docker = api((url) => {
      asked.push(decodeURIComponent(String(url)));
      return answer(JSON.stringify([{ State: 'exited', Status: 'Exited (2) 3 seconds ago' }]));
    });
    expect(await docker.state('flight-desk-hermes-setup-1')).toEqual({ status: 'exited', exitCode: 2 });
    expect(asked[0]).toMatch(/\/containers\/json\?all=1&filters=\{"name":\["\^\/flight-desk-hermes-setup-1\$"\]\}$/);
    await expect(api(() => answer('[]')).state('gone-1')).rejects.toThrow('no container');
  });
});
