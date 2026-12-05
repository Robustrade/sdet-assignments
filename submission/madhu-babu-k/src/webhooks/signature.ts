import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';

/** A8: `X-Signature: sha256=<hex>` = HMAC-SHA256 of the raw body. Constant-time compare. */
export function verifySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header?.startsWith(PREFIX)) return false;
  const given = header.slice(PREFIX.length);
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(given, 'hex'), expected);
}
