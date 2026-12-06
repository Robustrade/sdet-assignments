import { createHmac, timingSafeEqual } from 'node:crypto';
// HMAC-based webhook signing helper. Verification uses a constant-time comparison.
export class WebhookSignature {
    constructor(private readonly secret: string) { }
    sign(rawBody: string): string { return createHmac('sha256', this.secret).update(rawBody).digest('hex'); }
    verify(rawBody: string, signature: string | undefined): boolean {
        if (!signature)
            return false;
        const expected = Buffer.from(this.sign(rawBody));
        const actual = Buffer.from(signature);
        return expected.length === actual.length && timingSafeEqual(expected, actual);
    }
}
