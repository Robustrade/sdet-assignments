import { createHmac, timingSafeEqual } from 'node:crypto';

/** HMAC-SHA256 over the raw request body, hex encoded, compared in constant time. */
export class WebhookSignatureVerifier {
  constructor(private readonly secret: string) {}

  verify(rawBody: Buffer, signature: string | undefined): boolean {
    if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
    const expected = createHmac('sha256', this.secret).update(rawBody).digest();
    const given = Buffer.from(signature, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
