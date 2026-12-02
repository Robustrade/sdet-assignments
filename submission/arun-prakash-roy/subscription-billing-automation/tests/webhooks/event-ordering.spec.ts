import { describe, expect, it } from "vitest";
import { WebhookBuilder } from "../../builder/WebhookBuilder.js";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { useTestContext } from "../../fixtures/testContext.js";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import { createPendingInvoice, getFirstInvoiceId } from "../testData.js";

describe("Webhook event ordering", () => {
  const { getContext } = useTestContext();

  it("does not regress an invoice after success then failure", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const succeeded = new WebhookBuilder()
      .withEventId("evt_success_first")
      .withType("payment.succeeded")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();
    const failed = new WebhookBuilder()
      .withEventId("evt_failure_second")
      .withType("payment.failed")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();

    const successResponse = await context.webhookSimulator.deliver(succeeded);
    const failureResponse = await context.webhookSimulator.deliver(failed);

    expect(successResponse.body.status).toBe("processed");
    expect(failureResponse.body.status).toBe("ignored");
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "active"
    );
    expect(context.invoices.findById(invoiceId)?.status).toBe("paid");
  });

  it("allows a later successful webhook to settle a failed invoice", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const failed = new WebhookBuilder()
      .withEventId("evt_failure_before_success")
      .withType("payment.failed")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();
    const succeeded = new WebhookBuilder()
      .withEventId("evt_success_after_failure")
      .withType("payment.succeeded")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();

    await context.webhookSimulator.deliver(failed);
    const successResponse = await context.webhookSimulator.deliver(succeeded);

    expect(successResponse.body.status).toBe("processed");
    expect(context.invoices.findById(invoiceId)?.status).toBe("paid");
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "active"
    );
  });

  it("does not reactivate a canceled subscription", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    await context.subscriptionsApi.cancel(created.body.id);
    const payload = new WebhookBuilder()
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();

    const response = await context.webhookSimulator.deliver(payload);

    expect(response.body.status).toBe("ignored");
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "canceled"
    );
    expect(context.invoices.findById(invoiceId)?.status).toBe("pending");
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });

  it("records a refund event and updates the invoice", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );
    const invoiceId = getFirstInvoiceId(context, created.body.id);
    const refunded = new WebhookBuilder()
      .withEventId("evt_refund_001")
      .withType("payment.refunded")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(4900)
      .build();

    const response = await context.webhookSimulator.deliver(refunded);

    expect(response.status).toBe(200);
    expect(context.invoices.findById(invoiceId)?.status).toBe("refunded");
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "past_due"
    );
  });

  it("ignores a refund for an unpaid invoice", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const invoiceId = createPendingInvoice(context, created.body.id);
    const refunded = new WebhookBuilder()
      .withEventId("evt_refund_before_payment")
      .withType("payment.refunded")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(1900)
      .build();

    const response = await context.webhookSimulator.deliver(refunded);

    expect(response.body.status).toBe("ignored");
    expect(context.invoices.findById(invoiceId)?.status).toBe("pending");
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "trialing"
    );
  });

  it("does not restore a refunded invoice after a later payment success", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );
    const invoiceId = getFirstInvoiceId(context, created.body.id);
    const refund = new WebhookBuilder()
      .withEventId("evt_refund_then_success_refund")
      .withType("payment.refunded")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(4900)
      .build();
    const lateSuccess = new WebhookBuilder()
      .withEventId("evt_success_after_refund")
      .withType("payment.succeeded")
      .withSubscriptionId(created.body.id)
      .withInvoiceId(invoiceId)
      .withAmount(4900)
      .build();

    await context.webhookSimulator.deliver(refund);
    const response = await context.webhookSimulator.deliver(lateSuccess);

    expect(response.body.status).toBe("ignored");
    expect(context.invoices.findById(invoiceId)?.status).toBe("refunded");
    expect(context.subscriptions.findById(created.body.id)?.status).toBe(
      "past_due"
    );
  });
});
