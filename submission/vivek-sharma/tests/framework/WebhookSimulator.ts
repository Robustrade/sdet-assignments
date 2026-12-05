import { sign } from '../../src/signature';
import type { WebhookPayload } from './builders';

export interface SimulatedWebhook {
  /** Exact bytes sent on the wire (the signature is computed over these). */
  rawBody: string;
  headers: Record<string, string>;
}

/** Builds valid, unsigned, forged, tampered and malformed webhook requests. */
export class WebhookSimulator {
  constructor(private readonly secret: string) {}

  signed(payload: WebhookPayload): SimulatedWebhook {
    const rawBody = JSON.stringify(payload);
    return { rawBody, headers: this.headers(sign(rawBody, this.secret)) };
  }

  unsigned(payload: WebhookPayload): SimulatedWebhook {
    return { rawBody: JSON.stringify(payload), headers: this.headers() };
  }

  /** Signed with the wrong secret. */
  forged(payload: WebhookPayload): SimulatedWebhook {
    const rawBody = JSON.stringify(payload);
    return { rawBody, headers: this.headers(sign(rawBody, 'wrong-secret')) };
  }

  /** Valid signature for the original body, but the body was altered afterwards. */
  tampered(payload: WebhookPayload, override: Partial<WebhookPayload>): SimulatedWebhook {
    const original = this.signed(payload);
    return { rawBody: JSON.stringify({ ...payload, ...override }), headers: original.headers };
  }

  /** Correctly signed but not valid JSON. */
  malformed(rawBody = '{"event_id": '): SimulatedWebhook {
    return { rawBody, headers: this.headers(sign(rawBody, this.secret)) };
  }

  private headers(signature?: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...(signature ? { 'X-Provider-Signature': signature } : {}),
    };
  }
}
