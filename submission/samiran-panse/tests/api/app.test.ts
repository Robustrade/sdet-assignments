import {
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import request from "supertest";

import { createApp } from "../../src/api/app";
import { InMemoryBillingRepository } from "../../src/repositories/InMemoryBillingRepository";
import { MockPaymentProvider } from "../../src/providers/MockPaymentProvider";
import { SubscriptionService } from "../../src/services/SubscriptionService";

describe("Subscription API", () => {
  let repository: InMemoryBillingRepository;
  let paymentProvider: MockPaymentProvider;
  let subscriptionService: SubscriptionService;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    repository = new InMemoryBillingRepository();
    paymentProvider = new MockPaymentProvider();

    subscriptionService = new SubscriptionService(
      repository,
      paymentProvider
    );

    app = createApp(
      subscriptionService,
      "test-webhook-secret"
    );
  });

  it("should create and retrieve a subscription", async () => {
    const createResponse = await request(app)
      .post("/subscriptions")
      .send({
        customerId: "customer_123",
        plan: "basic",
        paymentMethodId: "pm_123",
      });

    expect(createResponse.status).toBe(201);
    expect(createResponse.body.id).toBeDefined();
    expect(createResponse.body.customerId).toBe("customer_123");
    expect(createResponse.body.plan).toBe("basic");
    expect(createResponse.body.status).toBe("trialing");

    const subscriptionId = createResponse.body.id;

    const getResponse = await request(app).get(
      `/subscriptions/${subscriptionId}`
    );

    expect(getResponse.status).toBe(200);
    expect(getResponse.body.id).toBe(subscriptionId);
    expect(getResponse.body.customerId).toBe("customer_123");
  });

  it("should return 400 when required fields are missing", async () => {
    const response = await request(app)
      .post("/subscriptions")
      .send({
        customerId: "customer_123",
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toBeDefined();
  });

  it("should return 400 when customerId is empty", async () => {
    const response = await request(app)
      .post("/subscriptions")
      .send({
        customerId: "",
        plan: "basic",
        paymentMethodId: "pm_123",
      });

    expect(response.status).toBe(400);
  });

  it("should return 404 for an unknown subscription", async () => {
    const response = await request(app).get(
      "/subscriptions/sub_unknown"
    );

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("Subscription not found");
  });

  it("should cancel an existing subscription", async () => {
    const createResponse = await request(app)
      .post("/subscriptions")
      .send({
        customerId: "customer_123",
        plan: "basic",
        paymentMethodId: "pm_123",
      });

    expect(createResponse.status).toBe(201);

    const subscriptionId = createResponse.body.id;

    const cancelResponse = await request(app).post(
      `/subscriptions/${subscriptionId}/cancel`
    );

    expect(cancelResponse.status).toBe(200);
    expect(cancelResponse.body.status).toBe("canceled");
  });
});