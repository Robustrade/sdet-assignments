import { createHmac } from 'node:crypto';
import type { WebhookPayload } from '../builders/WebhookEventBuilder';
import type { SubscriptionApiClient } from '../clients/SubscriptionApiClient';

/** Computes the provider's signature with its own HMAC code, independent of the service (A8). */
export function signatureFor(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

const toRaw = (payload: WebhookPayload | string) => (typeof payload === 'string' ? payload : JSON.stringify(payload));

/** Sends webhooks the way the provider would – or the way an attacker or a broken proxy would. */
export class WebhookSimulator {
  constructor(
    private readonly api: SubscriptionApiClient,
    private readonly secret: string,
  ) {}

  send(payload: WebhookPayload | string) {
    const raw = toRaw(payload);
    return this.api.postWebhook(raw, { 'X-Signature': signatureFor(raw, this.secret) });
  }

  sendWithWrongSecret(payload: WebhookPayload | string) {
    const raw = toRaw(payload);
    return this.api.postWebhook(raw, { 'X-Signature': signatureFor(raw, 'not-the-secret') });
  }

  sendUnsigned(payload: WebhookPayload | string) {
    return this.api.postWebhook(toRaw(payload));
  }

  /** Signs `signed`, then delivers `delivered` under that signature. */
  sendTampered(signed: WebhookPayload | string, delivered: WebhookPayload | string) {
    return this.api.postWebhook(toRaw(delivered), { 'X-Signature': signatureFor(toRaw(signed), this.secret) });
  }

  sendWithSignatureHeader(payload: WebhookPayload | string, header: string) {
    return this.api.postWebhook(toRaw(payload), { 'X-Signature': header });
  }
}
