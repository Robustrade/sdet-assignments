import { describe, expect, it } from "vitest";
import { WebhookBuilder } from "../../builder/WebhookBuilder.js";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { useTestContext } from "../../fixtures/testContext.js";
import { createPendingInvoice } from "../testData.js";

describe("Payment webhook signature validation", () => {
  const { getContext } = useTestContext();

  it("accepts a valid HMAC signature", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const payload = new WebhookBuilder()
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();
    const response = await context.webhookSimulator.deliver(payload);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("processed");
  });

  it("rejects invalid signatures without changing state", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const payload = new WebhookBuilder()
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();

    const response = await context.webhookSimulator.deliverWithSignature(
      payload,
      "invalid-signature"
    );

    expect(response.status).toBe(401);
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "trialing"
    );
    expect(context.webhookEvents.count()).toBe(0);
  });

  it("rejects a signed malformed JSON payload", async () => {
    const context = getContext();
    const rawBody = "{not-valid-json";
    const response = await context.webhookSimulator.deliverRaw(rawBody);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Malformed JSON");
  });

  it("rejects a signed payload with missing required fields", async () => {
    const context = getContext();
    const rawBody = JSON.stringify({ event_id: "evt_incomplete" });
    const response = await context.webhookSimulator.deliverRaw(rawBody);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Malformed webhook payload");
  });

  it.each([
    { event_id: "", type: "payment.succeeded" },
    { event_id: "evt_fraction", amount: 19.5 },
  ])(
    "rejects signed payloads with invalid identifiers or amount",
    async payload => {
      const context = getContext();
      const response = await context.webhookSimulator.deliverRaw(
        JSON.stringify(payload)
      );

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Malformed webhook payload");
      expect(context.webhookEvents.count()).toBe(0);
    }
  );

  it("rejects webhook events with mismatched invoice amounts", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id, 1900);
    const payload = new WebhookBuilder()
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(4900)
      .build();

    const response = await context.webhookSimulator.deliver(payload);

    expect(response.status).toBe(400);
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "trialing"
    );
    expect(context.webhookEvents.count()).toBe(0);
  });
});
