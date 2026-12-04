import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import crypto from "node:crypto";

import { createApp } from "../../src/api/app";
import { InMemoryBillingRepository } from "../../src/repositories/InMemoryBillingRepository";
import { MockPaymentProvider } from "../../src/providers/MockPaymentProvider";
import { SubscriptionService } from "../../src/services/SubscriptionService";

const WEBHOOK_SECRET = "test-webhook-secret";

function signBody(rawBody: string): string {
  const signature = crypto
    .createHmac("sha256", WEBHOOK_SECRET)
    .update(Buffer.from(rawBody, "utf8"))
    .digest("hex");

  return `sha256=${signature}`;
}

describe("Payment webhook API", () => {
  let subscriptionService: SubscriptionService;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const repository = new InMemoryBillingRepository();
    const paymentProvider = new MockPaymentProvider();

    subscriptionService = new SubscriptionService(
      repository,
      paymentProvider
    );

    vi.spyOn(subscriptionService, "processWebhook").mockResolvedValue({
      processed: true,
      reason: "processed",
    } as Awaited<
      ReturnType<typeof subscriptionService.processWebhook>
    >);

    app = createApp(subscriptionService, WEBHOOK_SECRET);
  });

  it("accepts a valid webhook signature", async () => {
    const rawBody = JSON.stringify({
      event_id: "evt_api_001",
      type: "payment.succeeded",
      subscription_id: "sub_api_001",
      invoice_id: "inv_api_001",
      amount: 1900,
      currency: "USD",
    });

    const signature = signBody(rawBody);

    const response = await request(app)
      .post("/webhooks/payment")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", signature)
      .send(rawBody);

    expect(response.status).toBe(200);
    expect(subscriptionService.processWebhook).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid webhook signature", async () => {
    const rawBody = JSON.stringify({
      event_id: "evt_api_002",
      type: "payment.succeeded",
      subscription_id: "sub_api_001",
      invoice_id: "inv_api_001",
      amount: 1900,
      currency: "USD",
    });

    const response = await request(app)
      .post("/webhooks/payment")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", "sha256=invalidsignature")
      .send(rawBody);

    expect(response.status).toBe(401);
    expect(subscriptionService.processWebhook).not.toHaveBeenCalled();
  });

  it("rejects a request without a webhook signature", async () => {
    const rawBody = JSON.stringify({
      event_id: "evt_api_003",
      type: "payment.succeeded",
      subscription_id: "sub_api_001",
      invoice_id: "inv_api_001",
      amount: 1900,
      currency: "USD",
    });

    const response = await request(app)
      .post("/webhooks/payment")
      .set("Content-Type", "application/json")
      .send(rawBody);

    expect(response.status).toBe(401);
    expect(subscriptionService.processWebhook).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON with a valid signature", async () => {
    const rawBody = '{"event_id": "evt_api_004", invalid json';

    const signature = signBody(rawBody);

    const response = await request(app)
      .post("/webhooks/payment")
      .set("Content-Type", "application/json")
      .set("x-webhook-signature", signature)
      .send(rawBody);

    expect(response.status).toBe(400);
    expect(subscriptionService.processWebhook).not.toHaveBeenCalled();
  });
});