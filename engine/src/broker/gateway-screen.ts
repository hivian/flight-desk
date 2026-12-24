import websocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { API } from '../../../shared/api.ts';

export type GatewayScreen = { host: string; port: number; passwordFile: string | null };

const NOT_SET = 'IB Gateway window not configured: IBKR_VNC_PASSWORD_FILE is missing from the desk’s .env.';

// IB Gateway's own window, shown in the browser: its login form, where the trader picks the live or the paper account,
// types the IBKR credentials and confirms on IBKR Mobile. The desk only relays the screen (VNC, on the machine's
// loopback) and never sees what is typed. Both routes sit behind the desk's session, like the rest of the API.
export async function registerGatewayScreen(app: FastifyInstance, screen: GatewayScreen): Promise<void> {
  await app.register(websocket);
  app.get(API.gatewayScreenPassword, async (_request, reply) => {
    if (!screen.passwordFile || !existsSync(screen.passwordFile)) return reply.code(503).send({ error: NOT_SET });
    return { password: readFileSync(screen.passwordFile, 'utf8').trim() };
  });
  app.get(API.gatewayScreen, { websocket: true }, (socket) => {
    const vnc = connect(screen.port, screen.host);
    const close = () => {
      vnc.destroy();
      socket.close();
    };
    vnc.on('data', (chunk) => socket.send(chunk));
    vnc.on('error', close);
    vnc.on('close', close);
    socket.on('message', (data: Buffer) => vnc.write(data));
    socket.on('close', () => vnc.destroy());
  });
}
