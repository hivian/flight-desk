import { createTransport } from 'nodemailer';
import { describe, expect, it } from 'vitest';
import { mailNotifier, smtpOptions } from './mail.ts';

const ACCOUNT = { host: 'smtp.example.com', port: 587, user: 'ada@example.com', password: 'app pass', from: 'ada@example.com', to: 'ada@example.org' };

describe('alerts by mail', () => {
  it('never logs in before TLS: from the start on 465, through STARTTLS required on any other port', () => {
    expect(smtpOptions(ACCOUNT)).toMatchObject({ secure: false, requireTLS: true, auth: { user: 'ada@example.com', pass: 'app pass' } });
    expect(smtpOptions({ ...ACCOUNT, port: 465 })).toMatchObject({ secure: true, requireTLS: false });
  });

  it('makes the alert’s bold first line the subject and the rest the body', async () => {
    const sent: { subject: string; text: string; from: { address: string }; to: { address: string }[] }[] = [];
    const transport = createTransport({ jsonTransport: true });
    const notify = mailNotifier(ACCOUNT, {
      sendMail: async (mail: Parameters<typeof transport.sendMail>[0]) => {
        const info = await transport.sendMail(mail);
        sent.push(JSON.parse(String(info.message)));
        return info;
      },
    } as unknown as typeof transport);
    await notify({ key: 'margin-low', message: '**Low margin cushion**\n12%, under your minimum of **20%**.' });
    expect(sent[0]).toMatchObject({ subject: 'Low margin cushion', text: '12%, under your minimum of 20%.', from: { address: 'ada@example.com' }, to: [{ address: 'ada@example.org' }] });
    await notify({ key: 'one-line', message: 'A single line' });
    expect(sent[1]).toMatchObject({ subject: 'A single line', text: 'A single line' });
  });
});
