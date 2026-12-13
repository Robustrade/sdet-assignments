import { createHmac } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/api/app.js";
import { SqliteDatabase } from "../../src/infrastructure/database/database.js";
import { SqliteCustomerRepository } from "../../src/infrastructure/repositories/sqlite-customer-repository.js";
import { FakePaymentProvider } from "../support/fakes/fake-payment-provider.js";
import { SubscriptionRequestBuilder } from "../support/builders/subscription-request-builder.js";

const WEBHOOK_SECRET = "webhook-test-secret";
const INVOICE_ID = "invoice-webhook-123";
const INVOICE_AMOUNT = 1999;

describe("POST /webhooks/payment-provider", () => {
  let database: SqliteDatabase;
  let paymentProvider: FakePaymentProvider;
  let app: express.Express;
  let subscriptionId: string;

  beforeEach(async () => {
    database = new SqliteDatabase(":memory:");
    new SqliteCustomerRepository(database).add("customer-123");
    paymentProvider = new FakePaymentProvider();

    const appDependencies = {
      database,
      paymentProvider,
      webhookSecret: WEBHOOK_SECRET,
    };
    app = createApp(appDependencies);

    const subscriptionResponse = await request(app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().build());

    expect(subscriptionResponse.status).toBe(201);
    subscriptionId = subscriptionResponse.body.id;

    database.connection
      .prepare(
        `INSERT INTO invoices (id, subscription_id, amount_minor_units, status)
         VALUES (?, ?, ?, ?)`,
      )
      .run(INVOICE_ID, subscriptionId, INVOICE_AMOUNT, "pending");
  });

  afterEach(() => {
    database.close();
  });

  function paymentSucceededPayload(): string {
    return JSON.stringify({
      event_id: "event-webhook-123",
      type: "payment.succeeded",
      subscription_id: subscriptionId,
      invoice_id: INVOICE_ID,
      amount: INVOICE_AMOUNT,
      currency: "USD",
    });
  }

  function paymentEventPayload(
    eventId: string,
    type: "payment.succeeded" | "payment.failed" | "payment.refunded",
  ): string {
    return JSON.stringify({
      event_id: eventId,
      type,
      subscription_id: subscriptionId,
      invoice_id: INVOICE_ID,
      amount: INVOICE_AMOUNT,
      currency: "USD",
    });
  }

  function signRawBody(rawBody: string): string {
    return createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
  }

  async function postRawWebhook(
    rawBody: string,
    signature?: string,
  ): Promise<request.Response> {
    let testRequest = request(app)
      .post("/webhooks/payment-provider")
      .set("Content-Type", "application/json");

    if (signature !== undefined) {
      testRequest = testRequest.set("X-Provider-Signature", signature);
    }

    return testRequest.send(rawBody);
  }

  function expectTrialInvoiceUnchanged(): void {
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "trialing" });

    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "pending" });

    expect(
      database.connection
        .prepare("SELECT COUNT(*) AS count FROM payments WHERE invoice_id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ count: 0 });

    expect(paymentProvider.calls).toHaveLength(0);
  }

  function expectWebhookAudit(
    eventId: string,
    type: string,
    processingStatus: "processed" | "ignored" | "duplicate",
    duplicateCount: number,
  ): void {
    expect(
      database.connection
        .prepare(
          `SELECT event_id, type, processing_status, duplicate_count
           FROM webhook_events
           WHERE event_id = ?`,
        )
        .get(eventId),
    ).toMatchObject({
      event_id: eventId,
      type,
      processing_status: processingStatus,
      duplicate_count: duplicateCount,
    });
  }

  it("activates a trial subscription for a validly signed payment.succeeded event", async () => {
    const rawBody = paymentSucceededPayload();

    const response = await postRawWebhook(rawBody, signRawBody(rawBody));

    expect(response.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "active" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "paid" });
    expect(
      database.connection
        .prepare(
          "SELECT outcome, amount_minor_units FROM payments WHERE invoice_id = ?",
        )
        .all(INVOICE_ID),
    ).toEqual([{ outcome: "succeeded", amount_minor_units: INVOICE_AMOUNT }]);
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("rejects payment.succeeded when its HMAC signature is invalid", async () => {
    const response = await postRawWebhook(paymentSucceededPayload(), "invalid-signature");

    expect(response.status).toBe(401);
    expectTrialInvoiceUnchanged();
  });

  it("rejects payment.succeeded when the HMAC signature is missing", async () => {
    const response = await postRawWebhook(paymentSucceededPayload());

    expect(response.status).toBe(401);
    expectTrialInvoiceUnchanged();
  });

  it("rejects malformed JSON without changing billing records", async () => {
    const rawBody = '{"event_id":';

    const response = await postRawWebhook(rawBody, signRawBody(rawBody));

    expect(response.status).toBe(400);
    expectTrialInvoiceUnchanged();
  });

  it("rejects an incomplete signed payment event without changing billing records", async () => {
    const rawBody = JSON.stringify({
      event_id: "event-incomplete-123",
      type: "payment.succeeded",
      subscription_id: subscriptionId,
      invoice_id: INVOICE_ID,
      amount: INVOICE_AMOUNT,
    });

    const response = await postRawWebhook(rawBody, signRawBody(rawBody));

    expect(response.status).toBe(400);
    expectTrialInvoiceUnchanged();
  });

  it("moves a trial subscription to past_due for a valid payment.failed event", async () => {
    const rawBody = paymentEventPayload(
      "event-payment-failed-123",
      "payment.failed",
    );

    const response = await postRawWebhook(rawBody, signRawBody(rawBody));

    expect(response.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "past_due" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "failed" });
    expect(
      database.connection
        .prepare(
          "SELECT outcome, amount_minor_units FROM payments WHERE invoice_id = ?",
        )
        .all(INVOICE_ID),
    ).toEqual([{ outcome: "failed", amount_minor_units: INVOICE_AMOUNT }]);
    expectWebhookAudit(
      "event-payment-failed-123",
      "payment.failed",
      "processed",
      0,
    );
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("processes a repeated event_id only once and records the duplicate delivery", async () => {
    const rawBody = paymentEventPayload(
      "event-duplicate-123",
      "payment.failed",
    );

    const firstResponse = await postRawWebhook(rawBody, signRawBody(rawBody));
    const duplicateResponse = await postRawWebhook(
      rawBody,
      signRawBody(rawBody),
    );

    expect(firstResponse.status).toBe(200);
    expect(duplicateResponse.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "past_due" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "failed" });
    expect(
      database.connection
        .prepare("SELECT COUNT(*) AS count FROM payments WHERE invoice_id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ count: 1 });
    expectWebhookAudit(
      "event-duplicate-123",
      "payment.failed",
      "processed",
      1,
    );
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("does not reverse payment.succeeded when payment.failed arrives later for the same invoice", async () => {
    const successBody = paymentEventPayload(
      "event-success-before-failure",
      "payment.succeeded",
    );
    const successResponse = await postRawWebhook(
      successBody,
      signRawBody(successBody),
    );
    const failureBody = paymentEventPayload(
      "event-late-failure",
      "payment.failed",
    );
    const failureResponse = await postRawWebhook(
      failureBody,
      signRawBody(failureBody),
    );

    expect(successResponse.status).toBe(200);
    expect(failureResponse.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "active" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "paid" });
    expect(
      database.connection
        .prepare(
          "SELECT outcome, amount_minor_units FROM payments WHERE invoice_id = ?",
        )
        .all(INVOICE_ID),
    ).toEqual([{ outcome: "succeeded", amount_minor_units: INVOICE_AMOUNT }]);
    expectWebhookAudit(
      "event-success-before-failure",
      "payment.succeeded",
      "processed",
      0,
    );
    expectWebhookAudit(
      "event-late-failure",
      "payment.failed",
      "ignored",
      0,
    );
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("keeps a canceled subscription canceled and audits a later payment success as ignored", async () => {
    database.connection
      .prepare("UPDATE subscriptions SET status = ? WHERE id = ?")
      .run("canceled", subscriptionId);
    const rawBody = paymentEventPayload(
      "event-success-after-cancellation",
      "payment.succeeded",
    );

    const response = await postRawWebhook(rawBody, signRawBody(rawBody));

    expect(response.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "canceled" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "pending" });
    expect(
      database.connection
        .prepare("SELECT COUNT(*) AS count FROM payments WHERE invoice_id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ count: 0 });
    expectWebhookAudit(
      "event-success-after-cancellation",
      "payment.succeeded",
      "ignored",
      0,
    );
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("records payment.refunded without changing subscription or payment state", async () => {
    const successBody = paymentEventPayload(
      "event-success-before-refund",
      "payment.succeeded",
    );
    const successResponse = await postRawWebhook(
      successBody,
      signRawBody(successBody),
    );
    const refundBody = paymentEventPayload(
      "event-refund-123",
      "payment.refunded",
    );
    const refundResponse = await postRawWebhook(
      refundBody,
      signRawBody(refundBody),
    );

    expect(successResponse.status).toBe(200);
    expect(refundResponse.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "active" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "paid" });
    expect(
      database.connection
        .prepare(
          "SELECT outcome, amount_minor_units FROM payments WHERE invoice_id = ?",
        )
        .all(INVOICE_ID),
    ).toEqual([{ outcome: "succeeded", amount_minor_units: INVOICE_AMOUNT }]);
    expectWebhookAudit(
      "event-refund-123",
      "payment.refunded",
      "processed",
      0,
    );
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("recovers a past-due subscription after a successful recurring payment retry", async () => {
    const activationBody = paymentEventPayload(
      "event-recurring-retry-activation",
      "payment.succeeded",
    );
    const activationResponse = await postRawWebhook(
      activationBody,
      signRawBody(activationBody),
    );

    expect(activationResponse.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "active" });
    expectWebhookAudit(
      "event-recurring-retry-activation",
      "payment.succeeded",
      "processed",
      0,
    );

    const recurringInvoiceId = "invoice-recurring-retry-456";
    database.connection
      .prepare(
        `INSERT INTO invoices (id, subscription_id, amount_minor_units, status)
         VALUES (?, ?, ?, ?)`,
      )
      .run(recurringInvoiceId, subscriptionId, INVOICE_AMOUNT, "pending");

    const failureEventId = "event-recurring-retry-failure";
    const failureBody = JSON.stringify({
      event_id: failureEventId,
      type: "payment.failed",
      subscription_id: subscriptionId,
      invoice_id: recurringInvoiceId,
      amount: INVOICE_AMOUNT,
      currency: "USD",
    });
    const failureResponse = await postRawWebhook(
      failureBody,
      signRawBody(failureBody),
    );

    expect(failureResponse.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "past_due" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(recurringInvoiceId),
    ).toMatchObject({ status: "failed" });
    expect(
      database.connection
        .prepare(
          `SELECT outcome, amount_minor_units
           FROM payments
           WHERE invoice_id = ?
           ORDER BY outcome`,
        )
        .all(recurringInvoiceId),
    ).toEqual([{ outcome: "failed", amount_minor_units: INVOICE_AMOUNT }]);
    expectWebhookAudit(
      failureEventId,
      "payment.failed",
      "processed",
      0,
    );

    const retryEventId = "event-recurring-retry-success";
    const retryBody = JSON.stringify({
      event_id: retryEventId,
      type: "payment.succeeded",
      subscription_id: subscriptionId,
      invoice_id: recurringInvoiceId,
      amount: INVOICE_AMOUNT,
      currency: "USD",
    });
    const retryResponse = await postRawWebhook(
      retryBody,
      signRawBody(retryBody),
    );

    expect(retryResponse.status).toBe(200);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "active" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(recurringInvoiceId),
    ).toMatchObject({ status: "paid" });
    expect(
      database.connection
        .prepare(
          `SELECT outcome, amount_minor_units
           FROM payments
           WHERE invoice_id = ?
           ORDER BY outcome`,
        )
        .all(recurringInvoiceId),
    ).toEqual([
      { outcome: "failed", amount_minor_units: INVOICE_AMOUNT },
      { outcome: "succeeded", amount_minor_units: INVOICE_AMOUNT },
    ]);
    expectWebhookAudit(
      failureEventId,
      "payment.failed",
      "processed",
      0,
    );
    expectWebhookAudit(
      retryEventId,
      "payment.succeeded",
      "processed",
      0,
    );
    expect(paymentProvider.calls).toHaveLength(0);
  });

  it("rolls back event and billing changes when payment persistence fails", async () => {
    database.connection.exec(`
      CREATE TRIGGER reject_webhook_payment
      BEFORE INSERT ON payments
      WHEN NEW.invoice_id = '${INVOICE_ID}'
      BEGIN
        SELECT RAISE(ABORT, 'forced payment persistence failure');
      END;
    `);
    const rawBody = paymentEventPayload(
      "event-rollback-123",
      "payment.succeeded",
    );

    const response = await postRawWebhook(rawBody, signRawBody(rawBody));

    expect(response.status).toBe(500);
    expect(
      database.connection
        .prepare("SELECT status FROM subscriptions WHERE id = ?")
        .get(subscriptionId),
    ).toMatchObject({ status: "trialing" });
    expect(
      database.connection
        .prepare("SELECT status FROM invoices WHERE id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ status: "pending" });
    expect(
      database.connection
        .prepare("SELECT COUNT(*) AS count FROM payments WHERE invoice_id = ?")
        .get(INVOICE_ID),
    ).toMatchObject({ count: 0 });
    expect(
      database.connection
        .prepare("SELECT COUNT(*) AS count FROM webhook_events WHERE event_id = ?")
        .get("event-rollback-123"),
    ).toMatchObject({ count: 0 });
    expect(paymentProvider.calls).toHaveLength(0);
  });
});
