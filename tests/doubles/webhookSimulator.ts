import crypto from 'crypto';

export class WebhookSimulator {
  constructor(private readonly secret: string) {}

  sign(rawPayload: string): string {
    return crypto.createHmac('sha256', this.secret).update(rawPayload).digest('hex');
  }

  invalidSignature(): string {
    return crypto.createHmac('sha256', 'wrong_secret').update('tampered').digest('hex');
  }
}