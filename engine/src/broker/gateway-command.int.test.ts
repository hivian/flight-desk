import { createServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { stopGateway } from './gateway-command.ts';

const servers: ReturnType<typeof createServer>[] = [];
const listening = (onCommand: (socket: Socket, command: string) => void) =>
  new Promise<number>((done) => {
    const server = createServer((socket) => socket.on('data', (data) => onCommand(socket, data.toString())));
    servers.push(server);
    server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port));
  });

afterEach(() => servers.splice(0).forEach((server) => server.close()));

describe('stopGateway', () => {
  it('sends STOP and resolves once IBC answers', async () => {
    const received: string[] = [];
    const port = await listening((socket, command) => {
      received.push(command);
      socket.write('OK\n');
    });
    await stopGateway('127.0.0.1', port);
    expect(received).toEqual(['STOP\n']);
  });

  it('fails on an IBC refusal', async () => {
    const port = await listening((socket) => socket.end('ERROR Command invalid\n'));
    await expect(stopGateway('127.0.0.1', port)).rejects.toThrow(/refuses the logout: ERROR Command invalid/);
  });

  it('fails when the relay closes without an answer, IBC not listening yet', async () => {
    const port = await listening((socket) => socket.end());
    await expect(stopGateway('127.0.0.1', port)).rejects.toThrow(/does not answer/);
  });
});

describe('stopGateway, silent', () => {
  it('gives up when IBC takes the command and never answers', async () => {
    const sockets: Socket[] = [];
    // Kept open, never answered: the client's own timeout closes it.
    const port = await listening((socket) => sockets.push(socket));
    await expect(stopGateway('127.0.0.1', port)).rejects.toThrow('does not answer');
    for (const socket of sockets) socket.destroy();
  }, 10_000);
});
