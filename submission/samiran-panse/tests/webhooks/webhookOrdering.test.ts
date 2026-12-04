import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { Subscription } from "../../src/domain/Subscription";

import {
  SubscriptionService,
  type PaymentWebhookPayload,
} from "../../src/services/SubscriptionService";

import {
  InMemoryBillingRepository,
} from "../../src/repositories/InMemoryBillingRepository";

import type {
  PaymentProvider,
} from "../../src/providers/PaymentProvider";

describe("Webhook ordering and idempotency", () => {
  let repository: InMemoryBillingRepository;
  let paymentProvider: PaymentProvider;
  let service: SubscriptionService;

  let subscription: Subscription;

  beforeEach(async () => {
    repository = new InMemoryBillingRepository();

    paymentProvider = {
      charge: vi.fn().mockResolvedValue({
        status: "succeeded",
        providerReference: "mock_payment_ref",
      }),
    } as unknown as PaymentProvider;

    service = new SubscriptionService(
      repository,
      paymentProvider,
    );

    subscription = {
      id: "sub_ordering_001",
      customerId: "cust_ordering_001",
      plan: "pro",
      paymentMethodId: "pm_test_visa",
      status: "trialing",
      createdAt: new Date("2026-12-04T09:00:00Z"),
      updatedAt: new Date("2026-12-04T09:00:00Z"),
      retryCount: 0,
    };

    repository.createSubscription(subscription);

    repository.addAuditEntry({
      subscriptionId: subscription.id,
      action: "SUBSCRIPTION_CREATED",
      toStatus: subscription.status,
      reason: "Test subscription created",
      createdAt: subscription.createdAt,
    });
  });

  function createPendingInvoice(
    invoiceIdempotencyKey: string,
  ) {
    return repository.createInvoice({
      subscriptionId: subscription.id,
      customerId: subscription.customerId,
      amount: 4900,
      currency: "USD",
      status: "pending",
      idempotencyKey: invoiceIdempotencyKey,
      createdAt: new Date("2026-12-04T09:00:00Z"),
      updatedAt: new Date("2026-12-04T09:00:00Z"),
    });
  }

  function createWebhookPayload(
    overrides: Partial<PaymentWebhookPayload> = {},
  ): PaymentWebhookPayload {
    return {
      event_id: "evt_default",
      type: "payment.succeeded",
      subscription_id: subscription.id,
      invoice_id: "inv_default",
      amount: 4900,
      currency: "USD",
      ...overrides,
    };
  }

  it("processes a successful payment and activates the subscription", async () => {
    const invoice = createPendingInvoice(
      "charge_success_001",
    );

    const result = await service.processWebhook(
      createWebhookPayload({
        event_id: "evt_success_001",
        type: "payment.succeeded",
        invoice_id: invoice.id,
      }),
    );

    const updatedSubscription =
      repository.getSubscription(subscription.id);

    const updatedInvoice =
      repository.getInvoice(invoice.id);

    expect(result).toEqual({
      duplicate: false,
      processed: true,
    });

    expect(updatedSubscription?.status).toBe(
      "active",
    );

    expect(updatedInvoice?.status).toBe(
      "paid",
    );

    expect(
      repository.getWebhookEvent("evt_success_001")
        ?.processingResult,
    ).toBe("processed");
  });

  it("does not let a failure event revert an already-paid invoice", async () => {
    const invoice = createPendingInvoice(
      "charge_success_then_failure",
    );

    await service.processWebhook(
      createWebhookPayload({
        event_id: "evt_success_then_failure",
        type: "payment.succeeded",
        invoice_id: invoice.id,
      }),
    );

    const result = await service.processWebhook(
      createWebhookPayload({
        event_id: "evt_failure_after_success",
        type: "payment.failed",
        invoice_id: invoice.id,
      }),
    );

    const updatedSubscription =
      repository.getSubscription(subscription.id);

    const updatedInvoice =
      repository.getInvoice(invoice.id);

    expect(result).toEqual({
      duplicate: false,
      processed: false,
    });

    expect(updatedSubscription?.status).toBe(
      "active",
    );

    expect(updatedInvoice?.status).toBe(
      "paid",
    );

    expect(
      repository.getWebhookEvent(
        "evt_failure_after_success",
      )?.processingResult,
    ).toBe("ignored");
  });

  it("allows a successful retry after a payment failure", async () => {
    const invoice = createPendingInvoice(
      "charge_failure_then_success",
    );

    const failureResult =
      await service.processWebhook(
        createWebhookPayload({
          event_id: "evt_payment_failure",
          type: "payment.failed",
          invoice_id: invoice.id,
        }),
      );

    expect(failureResult.processed).toBe(true);

    expect(
      repository.getSubscription(subscription.id)
        ?.status,
    ).toBe("past_due");

    expect(
      repository.getInvoice(invoice.id)?.status,
    ).toBe("failed");

    const successResult =
      await service.processWebhook(
        createWebhookPayload({
          event_id: "evt_payment_recovery",
          type: "payment.succeeded",
          invoice_id: invoice.id,
        }),
      );

    expect(successResult.processed).toBe(true);

    expect(
      repository.getSubscription(subscription.id)
        ?.status,
    ).toBe("active");

    expect(
      repository.getSubscription(subscription.id)
        ?.retryCount,
    ).toBe(0);

    expect(
      repository.getInvoice(invoice.id)?.status,
    ).toBe("paid");
  });

  it("does not process the same webhook event ID twice", async () => {
    const invoice = createPendingInvoice(
      "charge_duplicate_event",
    );

    const payload = createWebhookPayload({
      event_id: "evt_duplicate_001",
      type: "payment.succeeded",
      invoice_id: invoice.id,
    });

    const firstResult =
      await service.processWebhook(payload);

    const secondResult =
      await service.processWebhook(payload);

    expect(firstResult).toEqual({
      duplicate: false,
      processed: true,
    });

    expect(secondResult).toEqual({
      duplicate: true,
      processed: false,
    });

    expect(
      repository.getSubscription(subscription.id)
        ?.status,
    ).toBe("active");

    expect(
      repository.listInvoices(subscription.id),
    ).toHaveLength(1);

    expect(
      repository.listWebhookEvents(),
    ).toHaveLength(1);

    expect(
      repository.listAuditEntries(subscription.id),
    ).toHaveLength(2);
  });

  it("does not reactivate a canceled subscription through a late success webhook", async () => {
    const invoice = createPendingInvoice(
      "charge_canceled_subscription",
    );

    service.cancelSubscription(subscription.id);

    const result = await service.processWebhook(
      createWebhookPayload({
        event_id: "evt_late_success_after_cancel",
        type: "payment.succeeded",
        invoice_id: invoice.id,
      }),
    );

    expect(result).toEqual({
      duplicate: false,
      processed: false,
    });

    expect(
      repository.getSubscription(subscription.id)
        ?.status,
    ).toBe("canceled");

    expect(
      repository.getInvoice(invoice.id)?.status,
    ).toBe("pending");

    expect(
      repository.getWebhookEvent(
        "evt_late_success_after_cancel",
      )?.processingResult,
    ).toBe("ignored");
  });

  it("ignores an older payment failure that arrives after a newer success", async () => {
    const olderInvoice = createPendingInvoice(
      "charge_old_failure",
    );

    const newerInvoice = createPendingInvoice(
      "charge_new_success",
    );

    // Newer provider event arrives first.
    const newerSuccess = {
      ...createWebhookPayload({
        event_id: "evt_new_success",
        type: "payment.succeeded",
        invoice_id: newerInvoice.id,
      }),
      created_at: "2026-12-04T10:05:00Z",
    };

    const newerResult =
      await service.processWebhook(
        newerSuccess as PaymentWebhookPayload,
      );

    expect(newerResult.processed).toBe(true);

    expect(
      repository.getSubscription(subscription.id)
        ?.status,
    ).toBe("active");

    expect(
      repository.getInvoice(newerInvoice.id)
        ?.status,
    ).toBe("paid");

    // An older event with a different event ID and
    // a different invoice arrives afterward.
    const olderFailure = {
      ...createWebhookPayload({
        event_id: "evt_old_failure",
        type: "payment.failed",
        invoice_id: olderInvoice.id,
      }),
      created_at: "2026-12-04T10:02:00Z",
    };

    const olderResult =
      await service.processWebhook(
        olderFailure as PaymentWebhookPayload,
      );

    expect(olderResult).toEqual({
      duplicate: false,
      processed: false,
    });

    expect(
      repository.getSubscription(subscription.id)
        ?.status,
    ).toBe("active");

    expect(
      repository.getInvoice(newerInvoice.id)
        ?.status,
    ).toBe("paid");

    expect(
      repository.getInvoice(olderInvoice.id)
        ?.status,
    ).toBe("pending");

    expect(
      repository.getWebhookEvent("evt_old_failure")
        ?.processingResult,
    ).toBe("ignored");

    // No additional audit entry should be created
    // for the stale event.
    expect(
      repository.listAuditEntries(subscription.id),
    ).toHaveLength(2);
  });
});