import { describe, expect, it } from "vitest";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { SubscriptionService } from "../../src/services/SubscriptionService.js";
import { useTestContext } from "../../fixtures/testContext.js";
import { createPendingInvoice } from "../testData.js";

describe("Subscription lifecycle", () => {
  const { getContext } = useTestContext();

  it("supports trialing -> active after payment succeeds", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const payload = {
      event_id: "evt_trial_success",
      type: "payment.succeeded" as const,
      subscription_id: created.body.id,
      invoice_id: invoiceId,
      amount: 1900,
      currency: "USD",
    };

    await context.webhookSimulator.deliver(payload);

    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "active"
    );
  });

  it("supports trialing -> past_due after payment fails", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const payload = {
      event_id: "evt_trial_failure",
      type: "payment.failed" as const,
      subscription_id: created.body.id,
      invoice_id: invoiceId,
      amount: 1900,
      currency: "USD",
    };

    await context.webhookSimulator.deliver(payload);

    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "past_due"
    );
    expect(context.invoices.findById(invoiceId)?.status).toBe("failed");
  });

  it("supports active -> past_due after recurring payment failure", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id, 4900);
    const payload = {
      event_id: "evt_recurring_failure",
      type: "payment.failed" as const,
      subscription_id: created.body.id,
      invoice_id: invoiceId,
      amount: 4900,
      currency: "USD",
    };

    const response = await context.webhookSimulator.deliver(payload);

    expect(response.status).toBe(200);
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "past_due"
    );
  });

  it("supports past_due -> active after a retry succeeds", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const firstInvoiceId = createPendingInvoice(context, created.body.id);
    const failed = {
      event_id: "evt_initial_failure",
      type: "payment.failed" as const,
      subscription_id: created.body.id,
      invoice_id: firstInvoiceId,
      amount: 1900,
      currency: "USD",
    };
    await context.webhookSimulator.deliver(failed);

    const retryInvoiceId = createPendingInvoice(context, created.body.id);
    const succeeded = {
      event_id: "evt_retry_success",
      type: "payment.succeeded" as const,
      subscription_id: created.body.id,
      invoice_id: retryInvoiceId,
      amount: 1900,
      currency: "USD",
    };
    await context.webhookSimulator.deliver(succeeded);

    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "active"
    );
  });

  it("supports past_due -> canceled when retries are exhausted", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const failed = {
      event_id: "evt_before_exhaustion",
      type: "payment.failed" as const,
      subscription_id: created.body.id,
      invoice_id: invoiceId,
      amount: 1900,
      currency: "USD",
    };
    await context.webhookSimulator.deliver(failed);

    const service = new SubscriptionService(
      context.database,
      context.paymentProvider
    );
    const canceled = service.exhaustRetries(created.body.id);

    expect(canceled.status).toBe("canceled");
  });

  it.each(["trialing", "active", "canceled"] as const)(
    "rejects retry exhaustion for a %s subscription",
    async status => {
      const context = getContext();
      const created = await context.subscriptionsApi.create(
        new SubscriptionBuilder()
          .withCustomerId(context.customerId)
          .withPlan(status === "active" ? "pro" : "basic")
          .build()
      );
      if (status === "canceled") {
        await context.subscriptionsApi.cancel(created.body.id);
      }

      const service = new SubscriptionService(
        context.database,
        context.paymentProvider
      );

      expect(() => service.exhaustRetries(created.body.id)).toThrow(
        "Only past_due subscriptions can exhaust retries"
      );
      expect(context.subscriptions.findById(created.body.id)?.status).toBe(
        status
      );
    }
  );
});
