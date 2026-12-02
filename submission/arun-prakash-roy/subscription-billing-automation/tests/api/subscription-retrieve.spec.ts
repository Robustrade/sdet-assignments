import { describe, expect, it } from "vitest";
import { SubscriptionBuilder } from "../../builder/SubscriptionBuilder.js";
import { useTestContext } from "../../fixtures/testContext.js";

describe("GET /subscriptions/:id", () => {
  const { getContext } = useTestContext();

  it("returns the persisted subscription", async () => {
    const context = getContext();
    const created = await context.subscriptionsApi.create(
      new SubscriptionBuilder().withCustomerId(context.customerId).build()
    );

    const response = await context.subscriptionsApi.getById(created.body.id);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(created.body);
  });

  it("returns 404 for an unknown subscription", async () => {
    const context = getContext();
    const response = await context.subscriptionsApi.getById("sub_missing");
    expect(response.status).toBe(404);
  });
});
