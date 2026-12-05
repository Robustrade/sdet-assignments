import {
    createHmac,
    timingSafeEqual
} from 'node:crypto';

export function verifyWebhookSignature(
    body: Buffer,
    signature: string | undefined,
    secret: string
): boolean {

    if (!signature || !secret) {
        return false;
    }

    // SHA-256 hexadecimal signature contains 64 characters
    if (!/^[a-fA-F0-9]{64}$/.test(signature)) {
        return false;
    }

    const expected = createHmac('sha256', secret)
        .update(body)
        .digest();

    const received = Buffer.from(signature, 'hex');

    return timingSafeEqual(expected, received);

}
