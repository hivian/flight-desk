import { connect } from 'node:net';
import { msg, t } from '../../../shared/i18n.ts';

const ANSWER_MS = 5_000;
const UNREACHABLE = msg('IB Gateway ne répond pas à la déconnexion : elle est peut-être déjà arrêtée, ou en train de redémarrer.');

// Closes an IB Gateway through IBC, the program that runs it: Docker starts it again logged out, IBC having no command
// to log out alone. Its command server listens on the machine's loopback (compose of the ib-gateway stack) and answers
// OK, or ERROR and why. Without an answer, nothing says the command arrived: the relay accepts the connection even
// while IBC is still starting.
export function stopGateway(host: string, port: number): Promise<void> {
  return new Promise((done, fail) => {
    let answer = '';
    const socket = connect(port, host, () => socket.write('STOP\n'));
    socket.on('data', (chunk) => {
      answer += chunk.toString();
      socket.end();
    });
    socket.setTimeout(ANSWER_MS, () => socket.destroy());
    socket.on('error', () => undefined);
    socket.once('close', () => {
      if (answer.startsWith('OK')) return done();
      fail(new Error(answer ? t('IB Gateway refuse la déconnexion : {answer}', { answer: answer.trim() }) : t(UNREACHABLE)));
    });
  });
}
