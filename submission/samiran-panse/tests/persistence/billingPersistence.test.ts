import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  SubscriptionService,
  type PaymentWebhookPayload,
} from "../../src/services/SubscriptionService";

import { InMemoryBillingRepository } from "../../src/repositories/InMemoryBillingRepository";

import type { PaymentProvider } from "../../src/providers/PaymentProvider";

describe("Billing persistence and business invariants", () => {
  let repository: InMemoryBillingRepository;
  let paymentProvider: PaymentProvider;
  let subscriptionService: SubscriptionService;

  beforeEach(() => {
    repository = new InMemoryBillingRepository();

    paymentProvider = {
      charge: vi.fn(),
    } as unknown as PaymentProvider;

    subscriptionService = new SubscriptionService(
      repository,
      paymentProvider
    );
  });

  async function createSubscription() {
    return subscriptionService.createSubscription({
      customerId: "customer_persistence_001",
      plan: "basic",
      paymentMethodId: "pm_persistence_001",
    });
  }

  function createWebhookPayload(
    overrides: Partial<PaymentWebhookPayload> = {}
  ): PaymentWebhookPayload {
    return {
      event_id: "evt_persistence_001",
      type: "payment.succeeded",
      subscription_id: "sub_test",
      invoice_id: "inv_test",
      amount: 1900,
      currency: "USD",
      ...overrides,
    };
  }

  async function createPaidInvoice() {
    vi.mocked(paymentProvider.charge).mockResolvedValue({
      status: "succeeded",
      providerReference: "provider_payment_001",
    });

    const subscription = await createSubscription();

    await subscriptionService.processCharge(subscription);

    const invoices = repository.listInvoices(subscription.id);

    expect(invoices).toHaveLength(1);

    return {
      subscription,
      invoice: invoices[0],
    };
  }

  it("persists a paid invoice after successful payment", async () => {
    const { subscription, invoice } =
      await createPaidInvoice();

    const persistedInvoice =
      repository.getInvoice(invoice.id);

    expect(persistedInvoice?.status).toBe("paid");
    expect(persistedInvoice?.subscriptionId).toBe(
      subscription.id
    );
    expect(persistedInvoice?.providerReference).toBe(
      "provider_payment_001"
    );
  });

  it("persists a failed invoice after payment decline", async () => {
    vi.mocked(paymentProvider.charge).mockResolvedValue({
      status: "declined",
      providerReference: "provider_payment_declined",
    });

    const subscription = await createSubscription();

    await subscriptionService.processCharge(subscription);

    const invoices =
      repository.listInvoices(subscription.id);

    expect(invoices).toHaveLength(1);
    expect(invoices[0].status).toBe("failed");
    expect(invoices[0].providerReference).toBe(
      "provider_payment_declined"
    );
  });

  it("stores a webhook event and prevents duplicate processing", async () => {
    const { subscription, invoice } =
      await createPaidInvoice();

    const payload = createWebhookPayload({
      subscription_id: subscription.id,
      invoice_id: invoice.id,
      amount: invoice.amount,
      currency: invoice.currency,
    });

    const firstResult =
      await subscriptionService.processWebhook(payload);

    const secondResult =
      await subscriptionService.processWebhook(payload);

    expect(firstResult.processed).toBe(true);
    expect(firstResult.duplicate).toBe(false);

    expect(secondResult.processed).toBe(false);
    expect(secondResult.duplicate).toBe(true);

    expect(repository.listWebhookEvents()).toHaveLength(1);

    // The original payment was charged once.
    expect(paymentProvider.charge).toHaveBeenCalledTimes(1);
  });

  it("rejects a webhook with an incorrect invoice amount", async () => {
    const { subscription, invoice } =
      await createPaidInvoice();

    const payload = createWebhookPayload({
      event_id: "evt_wrong_amount",
      subscription_id: subscription.id,
      invoice_id: invoice.id,
      amount: invoice.amount + 500,
      currency: invoice.currency,
    });

    const result =
      await subscriptionService.processWebhook(payload);

    expect(result.processed).toBe(false);
    expect(result.duplicate).toBe(false);

    const persistedInvoice =
      repository.getInvoice(invoice.id);

    expect(persistedInvoice?.status).toBe("paid");
  });

  it("rejects a webhook with an incorrect currency", async () => {
    const { subscription, invoice } =
      await createPaidInvoice();

    const payload = createWebhookPayload({
      event_id: "evt_wrong_currency",
      subscription_id: subscription.id,
      invoice_id: invoice.id,
      amount: invoice.amount,
      currency: "EUR",
    });

    const result =
      await subscriptionService.processWebhook(payload);

    expect(result.processed).toBe(false);

    const persistedInvoice =
      repository.getInvoice(invoice.id);

    expect(persistedInvoice?.status).toBe("paid");
  });

  it("does not reactivate a canceled subscription from a late webhook", async () => {
    const subscription = await createSubscription();

    const invoice = repository.createInvoice({
      subscriptionId: subscription.id,
      customerId: subscription.customerId,
      amount: 1900,
      currency: "USD",
      status: "pending",
      idempotencyKey: "late_webhook_invoice_key",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    subscriptionService.cancelSubscription(
      subscription.id
    );

    const payload = createWebhookPayload({
      event_id: "evt_late_payment",
      subscription_id: subscription.id,
      invoice_id: invoice.id,
      amount: invoice.amount,
      currency: invoice.currency,
    });

    const result =
      await subscriptionService.processWebhook(payload);

    expect(result.processed).toBe(false);

    const persistedSubscription =
      subscriptionService.getSubscription(subscription.id);

    expect(persistedSubscription?.status).toBe("canceled");

    const persistedInvoice =
      repository.getInvoice(invoice.id);

    expect(persistedInvoice?.status).toBe("pending");
  });

  it("persists audit entries for subscription creation and payment", async () => {
    vi.mocked(paymentProvider.charge).mockResolvedValue({
      status: "succeeded",
      providerReference: "audit_payment_001",
    });

    const subscription = await createSubscription();

    await subscriptionService.processCharge(subscription);

    const auditEntries =
      repository.listAuditEntries(subscription.id);

    const actions = auditEntries.map(
      (entry) => entry.action
    );

    expect(actions).toContain("SUBSCRIPTION_CREATED");
    expect(actions).toContain("PAYMENT_SUCCEEDED");

    expect(auditEntries.length).toBeGreaterThanOrEqual(2);
  });
});