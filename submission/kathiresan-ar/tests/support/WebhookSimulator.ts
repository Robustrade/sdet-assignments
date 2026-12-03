import { createHmac } from 'node:crypto';
import type { ApiResponse, SubscriptionApiClient } from './SubscriptionApiClient';

/**
 * Plays the role of the payment provider sending webhooks.
 * The HMAC is computed here on purpose instead of reusing the service's helper,
 * so a bug in the service's signature code can't hide in the tests.
 */
export class WebhookSimulator {
  constructor(
    private readonly api: SubscriptionApiClient,
    private readonly secret: string,
  ) {}

  deliver(event: object): Promise<ApiResponse> {
    return this.deliverRaw(JSON.stringify(event));
  }

  /** Correctly signed, but the body can be anything (used for malformed payloads). */
  deliverRaw(rawBody: string): Promise<ApiResponse> {
    return this.api.postWebhook(rawBody, { 'X-Provider-Signature': this.sign(rawBody, this.secret) });
  }

  deliverWithForgedSignature(event: object): Promise<ApiResponse> {
    const body = JSON.stringify(event);
    return this.api.postWebhook(body, { 'X-Provider-Signature': this.sign(body, 'not-the-real-secret') });
  }

  deliverUnsigned(event: object): Promise<ApiResponse> {
    return this.api.postWebhook(JSON.stringify(event));
  }

  /** Signs one body but sends another – simulates tampering in transit. */
  deliverTampered(event: object, tamper: (e: any) => object): Promise<ApiResponse> {
    const signedBody = JSON.stringify(event);
    return this.api.postWebhook(JSON.stringify(tamper({ ...event })), {
      'X-Provider-Signature': this.sign(signedBody, this.secret),
    });
  }

  private sign(body: string, secret: string): string {
    return createHmac('sha256', secret).update(body).digest('hex');
  }
}
