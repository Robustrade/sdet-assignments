import type { Agent, Response } from "supertest";
import type { WebhookPayload } from "../src/types/billing.types.js";
import { ENDPOINTS } from "../src/config/endpoints.js";

export class WebhooksApi {
  constructor(private request: Agent) {}

  async send(payload: WebhookPayload, signature: string): Promise<Response> {
    const rawBody = JSON.stringify(payload);
    return this.request
      .post(ENDPOINTS.PAYMENT_WEBHOOK)
      .set("Content-Type", "application/json")
      .set("X-Provider-Signature", signature)
      .send(rawBody);
  }

  async sendRaw(rawBody: string, signature: string): Promise<Response> {
    return this.request
      .post(ENDPOINTS.PAYMENT_WEBHOOK)
      .set("Content-Type", "application/json")
      .set("X-Provider-Signature", signature)
      .send(rawBody);
  }
}
