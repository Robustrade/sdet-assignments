import { describe, expect, it } from "vitest";
import {
  SubscriptionBuilder,
} from "../../builder/SubscriptionBuilder.js";
import {
  SubscriptionAssertions,
} from "../../assertions/SubscriptionAssertions.js";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import { useTestContext } from "../../fixtures/testContext.js";
import { createPendingInvoice } from "../testData.js";

describe("End-to-end subscription lifecycle", () => {
  const { getContext } = useTestContext();

  it("creates a trial and persists activation after payment", async () => {
    const context = getContext();
    const createResponse = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("basic")
        .build()
    );

    expect(createResponse.status).toBe(201);
    expect(createResponse.body.status).toBe("trialing");
    new ProviderAssertions(context.paymentProvider).expectCalls(0);

    const invoiceId = createPendingInvoice(context, createResponse.body.id);
    const webhook = {
      event_id: "evt_e2e_first_payment",
      type: "payment.succeeded" as const,
      subscription_id: createResponse.body.id,
      invoice_id: invoiceId,
      amount: 1900,
      currency: "USD",
    };
    const webhookResponse = await context.webhookSimulator.deliver(webhook);

    expect(webhookResponse.status).toBe(200);
    const getResponse = await context.subscriptionsApi.getById(
      createResponse.body.id
    );
    expect(getResponse.body.status).toBe("active");
    await new SubscriptionAssertions(context.subscriptions).expectStatus(
      createResponse.body.id,
      "active"
    );
    expect(context.invoices.findById(invoiceId)?.status).toBe("paid");
    expect(context.webhookEvents.count()).toBe(1);
    expect(context.audit.countForSubscription(createResponse.body.id)).toBe(2);
    expect(context.audit.findBySubscription(createResponse.body.id)).toMatchObject([
      {
        previousStatus: null,
        newStatus: "trialing",
        reason: "subscription.created",
      },
      {
        previousStatus: "trialing",
        newStatus: "active",
        reason: "payment.succeeded",
      },
    ]);
  });
});
