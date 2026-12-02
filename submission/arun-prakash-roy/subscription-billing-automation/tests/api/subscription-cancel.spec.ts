import { describe, expect, it } from "vitest";
import { ProviderAssertions } from "../../assertions/ProviderAssertions.js";
import {
  SubscriptionBuilder,
} from "../../builder/SubscriptionBuilder.js";
import {
  SubscriptionAssertions,
} from "../../assertions/SubscriptionAssertions.js";
import { useTestContext } from "../../fixtures/testContext.js";

describe("POST /subscriptions/:id/cancel", () => {
  const { getContext } = useTestContext();

  it.each(["basic", "pro"])('cancels a %s subscription', async plan => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder()
        .withCustomerId(context.customerId)
        .withPlan(plan)
        .build()
    );

    const response = await context.subscriptionsApi.cancel(created.body.id);

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("canceled");
    await new SubscriptionAssertions(context.subscriptions).expectStatus(
      created.body.id,
      "canceled"
    );
    new ProviderAssertions(context.paymentProvider).expectCalls(
      plan === "pro" ? 1 : 0
    );
  });

  it("rejects cancellation when already canceled", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );
    await context.subscriptionsApi.cancel(created.body.id);

    const response = await context.subscriptionsApi.cancel(created.body.id);

    expect(response.status).toBe(409);
  });
});
