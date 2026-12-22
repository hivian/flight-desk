import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import type { DeviceInput } from '../../../shared/schemas.ts';

// A message to a browser through its maker's push service (Apple, Google, Mozilla, Microsoft), which carries it without
// reading it: encrypted for that browser alone (RFC 8291), signed by the desk (VAPID, RFC 8292).
const CURVE = 'prime256v1';
const RECORD_SIZE = 4096;
const TIMEOUT_MS = 15_000;
// A phone switched off gets it when it comes back, within the day.
const TTL_S = 86_400;
const TOKEN_S = 12 * 3600;
// Whom a push service would write to about the desk: the project, never the trader.
const SUBJECT = 'https://github.com/hivian/flight-desk';

export type VapidKeys = { publicKey: string; privateKey: string };
export function createVapidKeys(): VapidKeys {
  const pair = createECDH(CURVE);
  return { publicKey: pair.generateKeys('base64url'), privateKey: pair.getPrivateKey('base64url') };
}

type Sender = { salt: Buffer; privateKey?: Buffer };
// `sender`: a salt and a key pair of its own at each message; given by the test of the standard's example alone.
export function encrypted(message: string, { p256dh, auth }: DeviceInput['keys'], { salt, privateKey }: Sender = { salt: randomBytes(16) }): Buffer {
  const pair = createECDH(CURVE);
  if (privateKey) pair.setPrivateKey(privateKey);
  else pair.generateKeys();
  const theirs = Buffer.from(p256dh, 'base64url');
  const ours = pair.getPublicKey();
  const derive = (secret: Buffer, by: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync('sha256', secret, by, info, length));
  const secret = derive(pair.computeSecret(theirs), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const cipher = createCipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  // The byte 2 ends the last record, here the only one.
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, cipher.update(Buffer.from(`${message}\x02`)), cipher.final(), cipher.getAuthTag()]);
}

export function vapidToken(audience: string, { publicKey, privateKey }: VapidKeys, now: number): string {
  const point = Buffer.from(publicKey, 'base64url');
  const key = createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', d: privateKey, x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: Math.floor(now / 1000) + TOKEN_S, sub: SUBJECT })}`;
  return `${claims}.${sign('sha256', Buffer.from(claims), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

// The push service's answer, its status: 404 or 410, that browser is gone.
export async function pushTo({ endpoint, keys }: DeviceInput, message: string, vapid: VapidKeys, now: number, fetcher: typeof fetch): Promise<number> {
  const response = await fetcher(endpoint, {
    method: 'POST',
    headers: {
      authorization: `vapid t=${vapidToken(new URL(endpoint).origin, vapid, now)}, k=${vapid.publicKey}`,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(TTL_S),
      urgency: 'high',
    },
    body: new Uint8Array(encrypted(message, keys)),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await response.body?.cancel();
  return response.status;
}
