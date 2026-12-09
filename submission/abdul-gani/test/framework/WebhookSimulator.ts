import type { Express } from 'express';
import request from 'supertest';
import { sign } from '../../src/http/signature';
import type { ApiResponse, ErrorBody } from './ApiClient';
import type { WebhookPayload } from './builders/WebhookEventBuilder';

export interface WebhookAck {
  event_id: string;
  result: 'applied' | 'duplicate' | 'stale' | 'ignored' | 'rejected';
  detail: string | null;
}

/**
 * Plays the payment provider's side of webhooks: signs payloads with the shared
 * secret and posts them, or deliberately breaks the signature / body.
 */
export class WebhookSimulator {
  constructor(
    private readonly app: Express,
    private readonly secret: string,
  ) {}

  /** A correctly signed delivery. */
  async deliver(event: WebhookPayload): Promise<ApiResponse<WebhookAck & ErrorBody>> {
    const raw = JSON.stringify(event);
    return this.post(raw, sign(raw, this.secret));
  }

  /** Delivers the same events at the same time (no awaiting in between). */
  async deliverConcurrently(events: WebhookPayload[]): Promise<Array<ApiResponse<WebhookAck & ErrorBody>>> {
    return Promise.all(events.map((e) => this.deliver(e)));
  }

  async deliverSignedWith(event: WebhookPayload, secret: string): Promise<ApiResponse<ErrorBody>> {
    const raw = JSON.stringify(event);
    return this.post(raw, sign(raw, secret));
  }

  async deliverUnsigned(event: WebhookPayload): Promise<ApiResponse<ErrorBody>> {
    return this.post(JSON.stringify(event), null);
  }

  /** Signs the original body, then changes it in transit (e.g. a bigger amount). */
  async deliverTampered(event: WebhookPayload, tamper: (e: WebhookPayload) => WebhookPayload): Promise<ApiResponse<ErrorBody>> {
    const signature = sign(JSON.stringify(event), this.secret);
    return this.post(JSON.stringify(tamper(event)), signature);
  }

  /** Any raw body, correctly signed: tests malformed payloads that pass the signature check. */
  async deliverRawSigned(rawBody: string): Promise<ApiResponse<WebhookAck & ErrorBody>> {
    return this.post(rawBody, sign(rawBody, this.secret));
  }

  private async post<T>(rawBody: string, signature: string | null): Promise<ApiResponse<T>> {
    let req = request(this.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json');
    if (signature !== null) req = req.set('X-Provider-Signature', signature);
    const res = await req.send(rawBody);
    return { status: res.status, body: res.body as T };
  }
}
