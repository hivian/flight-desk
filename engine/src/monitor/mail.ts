import { createTransport, type Transporter } from 'nodemailer';
import type { MailSettingsChange } from '../../../shared/schemas.ts';
import type { Notify } from './hermes.ts';

const TIMEOUT_MS = 15_000;

// Port 465 speaks TLS from the start; any other must turn to TLS (STARTTLS) before the login, or nothing is sent: the
// password never travels in clear.
export const smtpOptions = ({ host, port, user, password }: MailSettingsChange) => ({
  host,
  port,
  secure: port === 465,
  requireTLS: port !== 465,
  auth: { user, pass: password },
  connectionTimeout: TIMEOUT_MS,
  greetingTimeout: TIMEOUT_MS,
  socketTimeout: TIMEOUT_MS,
});

// An alert by mail: its first line, bold for Discord, is the subject; the rest the body.
const plain = (line: string) => line.replaceAll('**', '');
export function mailNotifier(account: MailSettingsChange, transport: Transporter = createTransport(smtpOptions(account))): Notify {
  return async ({ message }) => {
    const [first = '', ...rest] = message.split('\n');
    await transport.sendMail({ from: account.from, to: account.to, subject: plain(first), text: rest.length ? rest.map(plain).join('\n') : plain(first) });
  };
}
