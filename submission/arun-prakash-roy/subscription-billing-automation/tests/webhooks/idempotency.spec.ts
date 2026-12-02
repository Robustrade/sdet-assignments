import { describe, expect, it } from "vitest";
import { WebhookBuilder } from "../../builder/WebhookBuilder.js";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { useTestContext } from "../../fixtures/testContext.js";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import { createPendingInvoice } from "../testData.js";

describe("Webhook idempotency", () => {
  const { getContext } = useTestContext();

  it("processes the same event only once", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const payload = new WebhookBuilder()
      .withEventId("evt_idempotency_001")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();
    const [firstResponse, secondResponse] = await Promise.all([
      context.webhookSimulator.deliver(payload),
      context.webhookSimulator.deliver(payload),
    ]);

    expect(
      [firstResponse.body.status, secondResponse.body.status].sort()
    ).toEqual(["duplicate", "processed"]);
    expect(context.invoices.countBySubscription(created.body.id)).toBe(1);
    expect(context.webhookEvents.count()).toBe(1);
    expect(
      context.webhookEvents.countDuplicateDeliveries(payload.event_id)
    ).toBe(1);
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "active"
    );
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });
});
