
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/api/app.js";
import { SqliteDatabase } from "../../src/infrastructure/database/database.js";
import { SqliteCustomerRepository } from "../../src/infrastructure/repositories/sqlite-customer-repository.js";
import { FakePaymentProvider } from "../support/fakes/fake-payment-provider.js";
import { SubscriptionRequestBuilder } from "../support/builders/subscription-request-builder.js";

describe("Subscription API", () => {
  let database: SqliteDatabase;
  let paymentProvider: FakePaymentProvider;
  let app: express.Express;

  beforeEach(() => {
    database = new SqliteDatabase(":memory:");
    new SqliteCustomerRepository(database).add("customer-123");
    paymentProvider = new FakePaymentProvider();
    app = createApp({ database, paymentProvider });
  });

  afterEach(() => {
    database.close();
  });

  function expectNoBusinessRecords(): void {
    for (const table of ["subscriptions", "invoices", "payments"]) {
      expect(
        database.connection.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(),
      ).toMatchObject({ count: 0 });
    }
  }

  it("creates a trialing basic subscription without charging", async () => {
    const response = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().build());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      customerId: "customer-123",
      planId: "basic",
      status: "trialing",
      trialDurationDays: 7,
    });

    expect(paymentProvider.calls).toHaveLength(0);

    const persisted = database.connection
      .prepare(
        "SELECT status, plan_id, customer_id, payment_method_id FROM subscriptions WHERE id = ?",
      )
      .get(response.body.id);

    expect(persisted).toMatchObject({
      status: "trialing",
      plan_id: "basic",
      customer_id: "customer-123",
      payment_method_id: "payment-method-123",
    });

    expect(
      database.connection.prepare("SELECT COUNT(*) AS count FROM invoices").get(),
    ).toMatchObject({ count: 0 });

    expect(
      database.connection.prepare("SELECT COUNT(*) AS count FROM payments").get(),
    ).toMatchObject({ count: 0 });
  });

  it("charges and persists an immediate-billing pro subscription", async () => {
    const response = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().withPlanId("pro").build());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      customerId: "customer-123",
      planId: "pro",
      status: "active",
      trialDurationDays: 0,
    });

    expect(paymentProvider.calls).toHaveLength(1);
    expect(paymentProvider.calls[0]).toMatchObject({
      customerId: "customer-123",
      paymentMethodId: "payment-method-123",
      amountMinorUnits: 1999,
    });

    expect(paymentProvider.calls[0]?.billingReference).toEqual(
      expect.any(String),
    );

    const persistedSubscription = database.connection
      .prepare("SELECT status, plan_id FROM subscriptions WHERE id = ?")
      .get(response.body.id);

    expect(persistedSubscription).toMatchObject({
      status: "active",
      plan_id: "pro",
    });

    expect(
      database.connection
        .prepare(
          "SELECT status, amount_minor_units FROM invoices WHERE subscription_id = ?",
        )
        .get(response.body.id),
    ).toMatchObject({
      status: "paid",
      amount_minor_units: 1999,
    });

    expect(
      database.connection
        .prepare(
          `SELECT outcome, amount_minor_units
           FROM payments
           WHERE invoice_id = (
             SELECT id FROM invoices WHERE subscription_id = ?
           )`,
        )
        .get(response.body.id),
    ).toMatchObject({
      outcome: "succeeded",
      amount_minor_units: 1999,
    });
  });

  it.each(["failed", "timeout"] as const)(
    "records an unsuccessful subscription creation when provider outcome is %s",
    async (outcome) => {
      paymentProvider.setOutcome(outcome);

      const response = await request(app)
        .post("/subscriptions")
        .send(new SubscriptionRequestBuilder().withPlanId("pro").build());

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        customerId: "customer-123",
        planId: "pro",
        status: "past_due",
        trialDurationDays: 0,
      });

      expect(paymentProvider.calls).toHaveLength(1);
      expect(paymentProvider.calls[0]).toMatchObject({
        customerId: "customer-123",
        paymentMethodId: "payment-method-123",
        amountMinorUnits: 1999,
      });

      expect(
        database.connection
          .prepare("SELECT status FROM subscriptions WHERE id = ?")
          .get(response.body.id),
      ).toMatchObject({ status: "past_due" });

      expect(
        database.connection
          .prepare(
            "SELECT status FROM invoices WHERE subscription_id = ?",
          )
          .get(response.body.id),
      ).toMatchObject({ status: "failed" });

      expect(
        database.connection
          .prepare(
            `SELECT outcome
             FROM payments
             WHERE invoice_id = (
               SELECT id FROM invoices WHERE subscription_id = ?
             )`,
          )
          .get(response.body.id),
      ).toMatchObject({ outcome: "failed" });

      expect(
        database.connection
          .prepare(
            `SELECT COUNT(*) AS count
             FROM payments
             WHERE invoice_id IN (
               SELECT id FROM invoices WHERE subscription_id = ?
             )
             AND outcome = 'succeeded'`,
          )
          .get(response.body.id),
      ).toMatchObject({ count: 0 });
    },
  );

  it("rejects unknown plans without creating records or charging", async () => {
    const response = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().withPlanId("enterprise").build());

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: "UNKNOWN_PLAN" });
    expect(paymentProvider.calls).toHaveLength(0);
    expectNoBusinessRecords();
  });

  it("rejects unknown customers without creating records or charging", async () => {
    const response = await request(app)
      .post("/subscriptions")
      .send(
        new SubscriptionRequestBuilder()
          .withCustomerId("unknown-customer")
          .build(),
      );

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: "CUSTOMER_NOT_FOUND" });
    expect(paymentProvider.calls).toHaveLength(0);
    expectNoBusinessRecords();
  });

  it.each([
    [
      "missing customer",
      { plan: "basic", payment_method_id: "payment-method-123" },
    ],
    [
      "empty customer",
      {
        customer_id: " ",
        plan: "basic",
        payment_method_id: "payment-method-123",
      },
    ],
    [
      "missing payment method",
      { customer_id: "customer-123", plan: "basic" },
    ],
    [
      "empty payment method",
      {
        customer_id: "customer-123",
        plan: "basic",
        payment_method_id: "",
      },
    ],
    [
      "missing plan",
      {
        customer_id: "customer-123",
        payment_method_id: "payment-method-123",
      },
    ],
  ])(
    "rejects %s before persistence or provider calls",
    async (_label, payload) => {
      const response = await request(app)
        .post("/subscriptions")
        .send(payload);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ error: "INVALID_REQUEST" });
      expect(paymentProvider.calls).toHaveLength(0);
      expectNoBusinessRecords();
    },
  );

  it("retrieves a created trial subscription with its persisted status", async () => {
    const creation = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().build());

    expect(creation.status).toBe(201);

    const response = await request(app).get(
      `/subscriptions/${creation.body.id}`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: creation.body.id,
      planId: "basic",
      status: "trialing",
    });
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(creation.body.id),
    ).toMatchObject({ status: response.body.status });
  });

  it("returns not found for an unknown subscription without side effects", async () => {
    const response = await request(app).get(
      "/subscriptions/unknown-subscription",
    );

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      error: "SUBSCRIPTION_NOT_FOUND",
    });
    expectNoBusinessRecords();
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("cancels a trial subscription without initiating billing", async () => {
    const creation = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().build());

    expect(creation.status).toBe(201);

    const response = await request(app).post(
      `/subscriptions/${creation.body.id}/cancel`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      kind: "canceled",
      id: creation.body.id,
      previousStatus: "trialing",
      currentStatus: "canceled",
    });
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(creation.body.id),
    ).toMatchObject({ status: "canceled" });
    expect(paymentProvider.calls).toHaveLength(0);
    expect(
      database.connection
        .prepare(
          "SELECT COUNT(*) AS count FROM invoices WHERE subscription_id = ?",
        )
        .get(creation.body.id),
    ).toMatchObject({ count: 0 });
    expect(
      database.connection
        .prepare(
          `SELECT COUNT(*) AS count
           FROM payments
           WHERE invoice_id IN (
             SELECT id FROM invoices WHERE subscription_id = ?
           )`,
        )
        .get(creation.body.id),
    ).toMatchObject({ count: 0 });
  });

  it("cancels an active subscription while preserving its successful payment", async () => {
    paymentProvider.setOutcome("succeeded");

    const creation = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().withPlanId("pro").build());

    expect(creation.status).toBe(201);
    expect(creation.body.status).toBe("active");
    expect(paymentProvider.calls).toHaveLength(1);

    const response = await request(app).post(
      `/subscriptions/${creation.body.id}/cancel`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      kind: "canceled",
      id: creation.body.id,
      previousStatus: "active",
      currentStatus: "canceled",
    });
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(creation.body.id),
    ).toMatchObject({ status: "canceled" });
    expect(
      database.connection
        .prepare(
          "SELECT status, amount_minor_units FROM invoices WHERE subscription_id = ?",
        )
        .get(creation.body.id),
    ).toMatchObject({ status: "paid", amount_minor_units: 1999 });
    expect(
      database.connection
        .prepare(
          `SELECT outcome, amount_minor_units
           FROM payments
           WHERE invoice_id IN (
             SELECT id FROM invoices WHERE subscription_id = ?
           )`,
        )
        .get(creation.body.id),
    ).toMatchObject({ outcome: "succeeded", amount_minor_units: 1999 });
    expect(paymentProvider.calls).toHaveLength(1);
  });

  it("rejects repeated cancellation of an already canceled subscription", async () => {
    const creation = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().build());

    expect(creation.status).toBe(201);

    const firstCancellation = await request(app).post(
      `/subscriptions/${creation.body.id}/cancel`,
    );
    expect(firstCancellation.status).toBe(200);

    const recordsBeforeRetry = database.connection
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM subscriptions) AS subscriptions,
           (SELECT COUNT(*) FROM invoices) AS invoices,
           (SELECT COUNT(*) FROM payments) AS payments`,
      )
      .get();

    const response = await request(app).post(
      `/subscriptions/${creation.body.id}/cancel`,
    );

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      error: "SUBSCRIPTION_ALREADY_CANCELED",
    });
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(creation.body.id),
    ).toMatchObject({ status: "canceled" });
    expect(
      database.connection
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM subscriptions) AS subscriptions,
             (SELECT COUNT(*) FROM invoices) AS invoices,
             (SELECT COUNT(*) FROM payments) AS payments`,
        )
        .get(),
    ).toEqual(recordsBeforeRetry);
    expect(paymentProvider.calls).toHaveLength(0);
  });
});
