import { describe, expect, it } from "vitest";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import { useTestContext } from "../../fixtures/testContext.js";

describe("POST /subscriptions/:id/change-plan", () => {
  const { getContext } = useTestContext();

  it.each([
    ["basic", "pro"],
    ["pro", "basic"],
  ] as const)("changes %s to %s immediately", async (initialPlan, nextPlan) => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan(initialPlan)
        .build()
    );
    const originalTrialEndsAt = created.body.trialEndsAt as string | null;
    const invoicesBefore = context.invoices.findBySubscription(created.body.id);
    const providerCallsBefore = context.paymentProvider.calls.length;

    const response = await context.subscriptionsApi.changePlan(
      created.body.id,
      nextPlan
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: created.body.id,
      plan: nextPlan,
      trialEndsAt: originalTrialEndsAt,
    });
    expect(context.subscriptions.findById(created.body.id)).toMatchObject({
      plan: nextPlan,
      trialEndsAt: originalTrialEndsAt,
    });
    expect(context.invoices.findBySubscription(created.body.id)).toEqual(
      invoicesBefore
    );
    expect(context.paymentProvider.calls).toHaveLength(providerCallsBefore);
  });

  it("returns 404 for an unknown subscription", async () => {
    const context = getContext();
    const response = await context.subscriptionsApi.changePlan(
      "sub_missing",
      "pro"
    );

    expect(response.status).toBe(404);
    expect(context.subscriptions.count()).toBe(0);
    expect(context.invoices.countBySubscription("sub_missing")).toBe(0);
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });

  it.each([undefined, "enterprise", ""])(
    "returns 400 for invalid plan %s",
    async plan => {
      const context = getContext();
      const created = await context.subscriptionsApi.create(
        new SubscriptionBuilder()
          .withCustomerId(context.customerId)
          .withPlan("basic")
          .build()
      );
      const before = context.subscriptions.findById(created.body.id);
      const response = await context.subscriptionsApi.changePlan(
        created.body.id,
        plan as string
      );

      expect(response.status).toBe(400);
      expect(context.subscriptions.findById(created.body.id)).toEqual(before);
      expect(context.invoices.findBySubscription(created.body.id)).toHaveLength(
        0
      );
      new ProviderAssertions(context.paymentProvider).expectCalls(0);
    }
  );

  it("returns 409 for a canceled subscription", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("basic")
        .build()
    );
    await context.subscriptionsApi.cancel(created.body.id);
    const before = context.subscriptions.findById(created.body.id);

    const response = await context.subscriptionsApi.changePlan(
      created.body.id,
      "pro"
    );

    expect(response.status).toBe(409);
    expect(context.subscriptions.findById(created.body.id)).toEqual(before);
    expect(context.invoices.findBySubscription(created.body.id)).toHaveLength(
      0
    );
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });

  it("returns 409 when the requested plan is already active", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan("basic")
        .build()
    );
    const before = context.subscriptions.findById(created.body.id);

    const response = await context.subscriptionsApi.changePlan(
      created.body.id,
      "basic"
    );

    expect(response.status).toBe(409);
    expect(context.subscriptions.findById(created.body.id)).toEqual(before);
    new ProviderAssertions(context.paymentProvider).expectCalls(0);
  });
});
