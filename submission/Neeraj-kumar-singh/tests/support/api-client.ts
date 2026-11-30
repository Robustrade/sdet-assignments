import { signWebhookBody } from '../../src/payments/webhook-signature.js';

export interface ApiResult {
  status: number;
  body: unknown;
}

/** Typed HTTP client. Scenario tests never call fetch directly. */
export class BillingApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly webhookSecret: string,
  ) {}

  createSubscription(body: Record<string, unknown>): Promise<ApiResult> {
    return this.request('POST', '/subscriptions', JSON.stringify(body));
  }

  getSubscription(id: string): Promise<ApiResult> {
    return this.request('GET', `/subscriptions/${encodeURIComponent(id)}`);
  }

  cancel(id: string): Promise<ApiResult> {
    return this.request('POST', `/subscriptions/${encodeURIComponent(id)}/cancel`, '{}');
  }

  bill(id: string): Promise<ApiResult> {
    return this.request('POST', `/subscriptions/${encodeURIComponent(id)}/bill`, '{}');
  }

  /**
   * Posts a raw webhook body.
   * Undefined signature signs the body. Null omits the header. A string is sent as-is.
   */
  postWebhook(rawBody: string, signature?: string | null): Promise<ApiResult> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (signature === undefined) {
      headers['X-Provider-Signature'] = signWebhookBody(this.webhookSecret, rawBody);
    } else if (signature !== null) {
      headers['X-Provider-Signature'] = signature;
    }
    return this.request('POST', '/webhooks/payment-provider', rawBody, headers);
  }

  private async request(
    method: string,
    path: string,
    body?: string,
    headers: Record<string, string> = { 'content-type': 'application/json' },
  ): Promise<ApiResult> {
    const response = await fetch(`${this.baseUrl}${path}`, { method, headers, body });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as unknown) : null,
    };
  }
}
