import { connect } from 'node:net';
import { t } from '../../../shared/text.ts';

const ANSWER_MS = 5_000;
const UNREACHABLE = 'IB Gateway does not answer the logout: it may already be stopped, or restarting.';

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
      fail(new Error(answer ? t('IB Gateway refuses the logout: {answer}', { answer: answer.trim() }) : UNREACHABLE));
    });
  });
}
