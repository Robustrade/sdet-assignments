import { createHmac } from 'node:crypto';
import type { SubscriptionApiClient, ApiResponse, ErrorBody, WebhookAck } from './api-client';
import type { WebhookEvent } from './builders/webhook-builder';

/**
 * Plays the role of the payment provider's webhook sender.
 *
 * Signs with its OWN HMAC implementation (not the service's verifier class) so that a bug in
 * the service's signature code cannot be masked by sharing it with the tests.
 */
export class WebhookSimulator {
  constructor(
    private readonly api: SubscriptionApiClient,
    private readonly secret: string,
  ) {}

  sign(rawBody: string, secret = this.secret): string {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
  }

  /** Correctly signed delivery. */
  deliver(event: WebhookEvent): Promise<ApiResponse<WebhookAck | ErrorBody>> {
    const raw = JSON.stringify(event);
    return this.api.postWebhook(raw, this.sign(raw));
  }

  /** Delivers the same event N times (provider redelivery). */
  async deliverTimes(event: WebhookEvent, times: number): Promise<ApiResponse<WebhookAck | ErrorBody>[]> {
    const responses = [];
    for (let i = 0; i < times; i++) responses.push(await this.deliver(event));
    return responses;
  }

  deliverUnsigned(event: WebhookEvent) {
    return this.api.postWebhook(JSON.stringify(event));
  }

  deliverSignedWithWrongSecret(event: WebhookEvent) {
    const raw = JSON.stringify(event);
    return this.api.postWebhook(raw, this.sign(raw, 'not-the-shared-secret'));
  }

  /** Signs the original body, then sends a modified one (e.g. an attacker bumping the amount). */
  deliverTampered(event: WebhookEvent, tamper: (e: WebhookEvent) => WebhookEvent) {
    const signature = this.sign(JSON.stringify(event));
    return this.api.postWebhook(JSON.stringify(tamper(event)), signature);
  }

  /** Arbitrary raw body, correctly signed — for malformed-payload tests that must pass auth. */
  deliverRaw(rawBody: string) {
    return this.api.postWebhook(rawBody, this.sign(rawBody));
  }
}
