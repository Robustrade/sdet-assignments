import { describe, expect, it } from "vitest";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import { useTestContext } from "../../fixtures/testContext.js";
import { SubscriptionService } from "../../src/services/SubscriptionService.js";
import type {
  PaymentOutcome,
  PaymentRequest,
  PaymentResult,
  Subscription,
} from "../../src/types/billing.types.js";
import type { TestContext } from "../../fixtures/testContext.js";
import { createPendingInvoice } from "../testData.js";

interface DeferredCharge {
  started: Promise<PaymentRequest>;
  resolve: (outcome: PaymentOutcome) => void;
  reject: () => void;
}

function deferNextCharge(context: TestContext): DeferredCharge {
  let resolveStarted: (request: PaymentRequest) => void = () => {};
  let resolveResult: (result: PaymentResult) => void = () => {};
  let rejectResult: (error: Error) => void = () => {};
  const started = new Promise<PaymentRequest>(resolve => {
    resolveStarted = resolve;
  });
  const result = new Promise<PaymentResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  context.paymentProvider.chargeMock.mockImplementationOnce(
    async (request: PaymentRequest) => {
      context.paymentProvider.calls.push({ ...request });
      resolveStarted(request);
      return result;
    }
  );

  return {
    started,
    resolve: outcome => resolveResult({ outcome, reference: "pay_deferred" }),
    reject: () => rejectResult(new Error("Payment provider timeout")),
  };
}

async function startPaymentAttempt(
  context: TestContext,
  flow: "create" | "retry"
): Promise<{ payment: Promise<Subscription>; deferred: DeferredCharge }> {
  const service = new SubscriptionService(
    context.database,
    context.paymentProvider
  );
  const deferred = deferNextCharge(context);

  if (flow === "create") {
    return {
      payment: service.create({
        customer_id: context.customerId,
        plan: "pro",
        payment_method_id: "pm_test_visa_4242",
      }),
      deferred,
    };
  }

  const created = await context.subscriptionsApi.create({
    customer_id: context.customerId,
    plan: "basic",
    payment_method_id: "pm_test_visa_4242",
  });
  const failedInvoiceId = createPendingInvoice(context, created.body.id);
  await context.webhookSimulator.deliver({
    event_id: "evt_race_retry_setup",
    type: "payment.failed",
    subscription_id: created.body.id,
    invoice_id: failedInvoiceId,
    amount: 1900,
    currency: "USD",
  });

  return { payment: service.retryPayment(created.body.id), deferred };
}

async function processPaymentWebhook(
  context: TestContext,
  request: PaymentRequest,
  type: "payment.succeeded" | "payment.failed",
  eventId: string
): Promise<string> {
  const invoice = context.invoices.findById(request.idempotencyKey);
  if (!invoice) {
    throw new Error(`Invoice ${request.idempotencyKey} was not created`);
  }
  const response = await context.webhookSimulator.deliver({
    event_id: eventId,
    type,
    subscription_id: invoice.subscriptionId,
    invoice_id: invoice.id,
    amount: invoice.amount,
    currency: invoice.currency,
  });
  return response.body.status as string;
}

describe("Payment provider interaction", () => {
  const { getContext } = useTestContext();

  it("moves an immediate-charge subscription to past_due on decline", async () => {
    const context = getContext();
    context.paymentProvider.setOutcome("decline");

    const response = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("past_due");
    new ProviderAssertions(context.paymentProvider).expectCalls(1);
    expect(context.invoices.countBySubscription(response.body.id)).toBe(1);
  });

  it("handles provider timeouts without activating the subscription", async () => {
    const context = getContext();
    context.paymentProvider.setOutcome("timeout");

    const response = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("past_due");
    new ProviderAssertions(context.paymentProvider).expectCalls(1);
    expect(
      context.invoices.findBySubscription(response.body.id)[0]?.status
    ).toBe("pending");
  });

  it("reuses the same invoice and idempotency key after a provider timeout", async () => {
    const context = getContext();
    context.paymentProvider.setOutcome("timeout");

    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );
    const firstAttempt = context.paymentProvider.calls[0];
    expect(firstAttempt).toBeDefined();

    context.paymentProvider.setOutcome("success");
    const service = new SubscriptionService(
      context.database,
      context.paymentProvider
    );
    const retried = await service.retryPayment(created.body.id);

    expect(retried.status).toBe("active");
    expect(context.invoices.findBySubscription(created.body.id)).toHaveLength(
      1
    );
    expect(context.paymentProvider.calls[1]?.idempotencyKey).toBe(
      firstAttempt?.idempotencyKey
    );
    expect(
      context.invoices.findBySubscription(created.body.id)[0]?.status
    ).toBe("paid");
  });

  it("retries a pending invoice at its stored amount after a plan change", async () => {
    const context = getContext();
    context.paymentProvider.setOutcome("timeout");
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("pro")
        .build()
    );
    const originalInvoice = context.invoices.findBySubscription(
      created.body.id
    )[0];
    expect(originalInvoice?.amount).toBe(4900);
    expect(originalInvoice?.status).toBe("pending");

    const changeResponse = await context.subscriptionsApi.changePlan(
      created.body.id,
      "basic"
    );
    expect(changeResponse.status).toBe(200);
    context.paymentProvider.setOutcome("success");

    const service = new SubscriptionService(
      context.database,
      context.paymentProvider
    );
    const retried = await service.retryPayment(created.body.id);

    expect(retried.status).toBe("active");
    expect(context.paymentProvider.calls[1]).toMatchObject({
      amount: 4900,
      currency: "USD",
      idempotencyKey: originalInvoice?.id,
    });
    expect(context.invoices.findBySubscription(created.body.id)).toHaveLength(
      1
    );
    expect(context.invoices.findById(originalInvoice?.id ?? "")).toMatchObject({
      amount: 4900,
      status: "paid",
    });
  });

  it("charges a past_due subscription once when retrying payment", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const failedInvoiceId = createPendingInvoice(context, created.body.id);
    const failedEvent = {
      event_id: "evt_retry_setup_failure",
      type: "payment.failed" as const,
      subscription_id: created.body.id,
      invoice_id: failedInvoiceId,
      amount: 1900,
      currency: "USD",
    };
    await context.webhookSimulator.deliver(failedEvent);

    const service = new SubscriptionService(
      context.database,
      context.paymentProvider
    );
    const retried = await service.retryPayment(created.body.id);

    expect(retried.status).toBe("active");
    new ProviderAssertions(context.paymentProvider).expectCalls(1);
    expect(context.paymentProvider.calls[0]).toMatchObject({
      customerId: context.customerId,
      paymentMethodId: "pm_test_visa_4242",
      amount: 1900,
      currency: "USD",
    });
    expect(context.invoices.findBySubscription(created.body.id)).toHaveLength(
      2
    );
    expect(
      context.invoices.findBySubscription(created.body.id)[1]?.status
    ).toBe("paid");
  });

  it("keeps a subscription past_due when a retry is declined", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    const failedInvoiceId = createPendingInvoice(context, created.body.id);
    await context.webhookSimulator.deliver({
      event_id: "evt_retry_decline_setup",
      type: "payment.failed",
      subscription_id: created.body.id,
      invoice_id: failedInvoiceId,
      amount: 1900,
      currency: "USD",
    });
    context.paymentProvider.setOutcome("decline");

    const service = new SubscriptionService(
      context.database,
      context.paymentProvider
    );
    const retried = await service.retryPayment(created.body.id);

    expect(retried.status).toBe("past_due");
    expect(context.invoices.findBySubscription(created.body.id)).toHaveLength(
      2
    );
    expect(
      context.invoices.findBySubscription(created.body.id)[1]?.status
    ).toBe("failed");
  });

  it.each([
    ["create", "success"],
    ["create", "decline"],
    ["retry", "success"],
    ["retry", "decline"],
  ] as const)(
    "does not overwrite a successful webhook during %s when the provider returns %s",
    async (flow, outcome) => {
      const context = getContext();
      const { payment, deferred } = await startPaymentAttempt(context, flow);
      const request = await deferred.started;

      expect(
        await processPaymentWebhook(
          context,
          request,
          "payment.succeeded",
          `evt_${flow}_webhook_success_${outcome}`
        )
      ).toBe("processed");
      const invoice = context.invoices.findById(request.idempotencyKey);
      if (!invoice) {
        throw new Error(`Invoice ${request.idempotencyKey} was not created`);
      }
      const auditAfterWebhook = context.audit.findBySubscription(
        invoice.subscriptionId
      );

      deferred.resolve(outcome);
      const result = await payment;

      expect(result.status).toBe("active");
      expect(context.invoices.findById(invoice.id)).toMatchObject({
        status: "paid",
        providerReference: `webhook_evt_${flow}_webhook_success_${outcome}`,
      });
      expect(
        context.subscriptions.findById(invoice.subscriptionId)?.status
      ).toBe("active");
      expect(context.audit.findBySubscription(invoice.subscriptionId)).toEqual(
        auditAfterWebhook
      );
    }
  );

  it.each([
    ["create", "success"],
    ["create", "decline"],
    ["retry", "success"],
    ["retry", "decline"],
  ] as const)(
    "does not overwrite a failed webhook during %s when the provider returns %s",
    async (flow, outcome) => {
      const context = getContext();
      const { payment, deferred } = await startPaymentAttempt(context, flow);
      const request = await deferred.started;

      expect(
        await processPaymentWebhook(
          context,
          request,
          "payment.failed",
          `evt_${flow}_webhook_failure_${outcome}`
        )
      ).toBe("processed");
      const invoice = context.invoices.findById(request.idempotencyKey);
      if (!invoice) {
        throw new Error(`Invoice ${request.idempotencyKey} was not created`);
      }
      const auditAfterWebhook = context.audit.findBySubscription(
        invoice.subscriptionId
      );

      deferred.resolve(outcome);
      const result = await payment;

      expect(result.status).toBe("past_due");
      expect(context.invoices.findById(invoice.id)).toMatchObject({
        status: "failed",
        providerReference: `webhook_evt_${flow}_webhook_failure_${outcome}`,
      });
      expect(
        context.subscriptions.findById(invoice.subscriptionId)?.status
      ).toBe("past_due");
      expect(context.audit.findBySubscription(invoice.subscriptionId)).toEqual(
        auditAfterWebhook
      );
    }
  );

  it("does not regress a successful create webhook when the provider times out", async () => {
    const context = getContext();
    const { payment, deferred } = await startPaymentAttempt(context, "create");
    const request = await deferred.started;

    await processPaymentWebhook(
      context,
      request,
      "payment.succeeded",
      "evt_create_webhook_before_timeout"
    );
    const invoice = context.invoices.findById(request.idempotencyKey);
    if (!invoice) {
      throw new Error(`Invoice ${request.idempotencyKey} was not created`);
    }
    const auditAfterWebhook = context.audit.findBySubscription(
      invoice.subscriptionId
    );

    deferred.reject();
    const result = await payment;

    expect(result.status).toBe("active");
    expect(context.invoices.findById(invoice.id)).toMatchObject({
      status: "paid",
      providerReference: "webhook_evt_create_webhook_before_timeout",
    });
    expect(context.subscriptions.findById(invoice.subscriptionId)?.status).toBe(
      "active"
    );
    expect(context.audit.findBySubscription(invoice.subscriptionId)).toEqual(
      auditAfterWebhook
    );
  });
});
