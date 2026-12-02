import { describe, expect, it } from "vitest";
import {
  SubscriptionBuilder,
} from "../../builder/SubscriptionBuilder.js";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import {
  SubscriptionAssertions,
} from "../../assertions/SubscriptionAssertions.js";
import { useTestContext } from "../../fixtures/testContext.js";

describe("POST /subscriptions", () => {
  const { getContext } = useTestContext();

  it("creates a trialing subscription and persists the response", async () => {
    const context = getContext();
    const payload = new SubscriptionBuilder()
      .withCustomerId(context.customerId)
      .withPlan("basic")
      .build();

    const response = await context.subscriptionsApi.create(payload);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      customerId: context.customerId,
      plan: "basic",
      status: "trialing",
    });
    expect(response.body.trialEndsAt).toBeTruthy();
    const trialDuration =
      Date.parse(response.body.trialEndsAt) -
      Date.parse(response.body.createdAt);
    const fourteenDays = 14 * 24 * 60 * 60 * 1000;
    expect(trialDuration).toBeGreaterThanOrEqual(fourteenDays - 1000);
    expect(trialDuration).toBeLessThanOrEqual(fourteenDays + 1000);
    new SubscriptionAssertions(
      context.subscriptions
    ).expectApiAndDatabaseToMatch(response.body);
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });

  it("charges pro immediately at the configured amount", async () => {
    const context = getContext();
    const payload = new SubscriptionBuilder()
      .withCustomerId(context.customerId)
      .withPlan("pro")
      .build();

    const response = await context.subscriptionsApi.create(payload);

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("active");
    expect(response.body.trialEndsAt).toBeNull();
    new ProviderAssertions(context.paymentProvider).expectCalls(1);
    expect(context.paymentProvider.calls[0]).toMatchObject({
      customerId: context.customerId,
      paymentMethodId: payload.payment_method_id,
      amount: 4900,
      currency: "USD",
    });
    expect(context.paymentProvider.calls[0]?.idempotencyKey).toMatch(/^inv_/);
    const invoices = context.invoices.findBySubscription(response.body.id);
    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.status).toBe("paid");
  });

  it("rejects unknown plans without persistence or provider calls", async () => {
    const context = getContext();
    const payload = new SubscriptionBuilder()
      .withCustomerId(context.customerId)
      .withPlan("enterprise")
      .build();

    const response = await context.subscriptionsApi.create(payload);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Unknown plan");
    expect(context.subscriptions.count()).toBe(0);
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });

  it("rejects an unknown customer without provider calls", async () => {
    const context = getContext();
    const payload = new SubscriptionBuilder()
      .withCustomerId("cust_missing")
      .withPlan("pro")
      .build();

    const response = await context.subscriptionsApi.create(payload);

    expect(response.status).toBe(404);
    expect(context.subscriptions.count()).toBe(0);
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });

  it("rejects missing required fields", async () => {
    const context = getContext();
    const response = await context.subscriptionsApi.create({
      customer_id: context.customerId,
      plan: "basic",
      payment_method_id: "",
    });

    expect(response.status).toBe(400);
    expect(context.subscriptions.count()).toBe(0);
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });
});
