import { signPayload } from '../../src/billingService';
import { ApiClient } from './ApiClient';
import { WebhookEventBuilder } from './builders';

type Payload = WebhookEventBuilder | Record<string, unknown>;

/** Plays the payment provider: builds signed, unsigned and forged deliveries. */
export class WebhookSimulator {
  constructor(private readonly api: ApiClient, private readonly secret: string) {}

  private raw(p: Payload) { return JSON.stringify(p instanceof WebhookEventBuilder ? p.build() : p); }

  send(p: Payload) { const raw = this.raw(p); return this.api.postWebhook(raw, signPayload(raw, this.secret)); }
  sendRawSigned(rawBody: string) { return this.api.postWebhook(rawBody, signPayload(rawBody, this.secret)); }
  sendUnsigned(p: Payload) { return this.api.postWebhook(this.raw(p)); }
  sendForged(p: Payload) { const raw = this.raw(p); return this.api.postWebhook(raw, signPayload(raw, 'wrong-secret')); }
  /** Valid signature for the original body, then the body is tampered with. */
  sendTampered(p: Payload, tamper: (raw: string) => string) {
    const raw = this.raw(p);
    return this.api.postWebhook(tamper(raw), signPayload(raw, this.secret));
  }
}
