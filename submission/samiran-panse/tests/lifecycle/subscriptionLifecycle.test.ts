import { beforeEach, describe, expect, it, vi } from "vitest";

import { SubscriptionService } from "../../src/services/SubscriptionService";
import { InMemoryBillingRepository } from "../../src/repositories/InMemoryBillingRepository";
import type { PaymentProvider } from "../../src/providers/PaymentProvider";

describe("Subscription lifecycle", () => {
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

  async function createTrialSubscription() {
    return subscriptionService.createSubscription({
      customerId: "customer_001",
      plan: "basic",
      paymentMethodId: "pm_001",
    });
  }

  it("creates a subscription in trialing status", async () => {
    const subscription = await createTrialSubscription();

    expect(subscription.status).toBe("trialing");
    expect(subscription.retryCount).toBe(0);
  });

  it("transitions from trialing to active when payment succeeds", async () => {
    vi.mocked(paymentProvider.charge).mockResolvedValue({
      status: "succeeded",
      providerReference: "pay_success_001",
    });

    const subscription = await createTrialSubscription();

    await subscriptionService.processCharge(subscription);

    const updatedSubscription =
      subscriptionService.getSubscription(subscription.id);

    expect(updatedSubscription?.status).toBe("active");
    expect(updatedSubscription?.retryCount).toBe(0);
    expect(paymentProvider.charge).toHaveBeenCalledTimes(1);
  });

  it("transitions from trialing to past_due when payment fails", async () => {
    vi.mocked(paymentProvider.charge).mockResolvedValue({
      status: "declined",
      providerReference: "pay_declined_001",
    });

    const subscription = await createTrialSubscription();

    await subscriptionService.processCharge(subscription);

    const updatedSubscription =
      subscriptionService.getSubscription(subscription.id);

    expect(updatedSubscription?.status).toBe("past_due");
    expect(updatedSubscription?.retryCount).toBe(1);
    expect(paymentProvider.charge).toHaveBeenCalledTimes(1);
  });

  it("transitions from past_due to active when retry payment succeeds", async () => {
    vi.mocked(paymentProvider.charge)
      .mockResolvedValueOnce({
        status: "declined",
        providerReference: "pay_declined_002",
      })
      .mockResolvedValueOnce({
        status: "succeeded",
        providerReference: "pay_success_002",
      });

    const subscription = await createTrialSubscription();

    // First payment fails: trialing -> past_due
    await subscriptionService.processCharge(subscription);

    const pastDueSubscription =
      subscriptionService.getSubscription(subscription.id)!;

    expect(pastDueSubscription.status).toBe("past_due");

    // Retry succeeds: past_due -> active
    await subscriptionService.processCharge(pastDueSubscription);

    const updatedSubscription =
      subscriptionService.getSubscription(subscription.id);

    expect(updatedSubscription?.status).toBe("active");
    expect(updatedSubscription?.retryCount).toBe(0);
    expect(paymentProvider.charge).toHaveBeenCalledTimes(2);
  });

  it("transitions from active to past_due when renewal payment fails", async () => {
    vi.mocked(paymentProvider.charge)
      .mockResolvedValueOnce({
        status: "succeeded",
        providerReference: "pay_success_003",
      })
      .mockResolvedValueOnce({
        status: "declined",
        providerReference: "pay_declined_003",
      });

    const subscription = await createTrialSubscription();

    // Initial successful payment: trialing -> active
    await subscriptionService.processCharge(subscription);

    const activeSubscription =
      subscriptionService.getSubscription(subscription.id)!;

    expect(activeSubscription.status).toBe("active");

    // Renewal failure: active -> past_due
    await subscriptionService.processCharge(activeSubscription);

    const updatedSubscription =
      subscriptionService.getSubscription(subscription.id);

    expect(updatedSubscription?.status).toBe("past_due");
    expect(updatedSubscription?.retryCount).toBe(1);
    expect(paymentProvider.charge).toHaveBeenCalledTimes(2);
  });

  it("transitions from past_due to canceled when retries are exhausted", async () => {
    vi.mocked(paymentProvider.charge).mockResolvedValue({
      status: "declined",
      providerReference: "pay_declined_004",
    });

    const subscription = await createTrialSubscription();

    // trialing -> past_due
    await subscriptionService.processCharge(subscription);

    const pastDueSubscription =
      subscriptionService.getSubscription(subscription.id)!;

    expect(pastDueSubscription.status).toBe("past_due");

    // past_due -> canceled
    const canceledSubscription =
      subscriptionService.exhaustRetries(subscription.id);

    expect(canceledSubscription.status).toBe("canceled");
  });

  it("rejects invalid lifecycle transitions", async () => {
    const subscription = await createTrialSubscription();

    // A trialing subscription cannot be marked as having exhausted retries.
    expect(() =>
      subscriptionService.exhaustRetries(subscription.id)
    ).toThrow();
  });

  it("does not reactivate a canceled subscription", async () => {
    const subscription = await createTrialSubscription();

    const canceledSubscription =
      subscriptionService.cancelSubscription(subscription.id);

    expect(canceledSubscription.status).toBe("canceled");

    // Simulate a late successful payment event.
    await subscriptionService.processCharge(
      canceledSubscription,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      true,
      "late_payment_001"
    );

    const updatedSubscription =
      subscriptionService.getSubscription(subscription.id);

    expect(updatedSubscription?.status).toBe("canceled");
  });
});