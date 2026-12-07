import { createHmac } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createFixture } from "../src/app.js";
import { SubscriptionApiClient } from "../src/api-client.js";
import { SubscriptionRequestBuilder, WebhookPayloadBuilder } from "../src/builders.js";
import { Invoice, plans } from "../src/domain.js";
import { canTransition, transition } from "../src/lifecycle.js";
import { MockPaymentProvider } from "../src/provider.js";

function expectLifecycleInvariants(fixture: ReturnType<typeof createFixture>): void {
  for (const subscription of fixture.repositories.subscriptions.values()) {
    const invoices = fixture.repositories.invoicesFor(subscription.id);

    if (subscription.status === "active") {
      expect(invoices.some((invoice) => invoice.status === "succeeded")).toBe(true);
    }

    if (subscription.status === "canceled") {
      for (const entry of fixture.repositories.auditFor(subscription.id)) {
        if (entry.fromStatus === "canceled") {
          expect(entry.toStatus).toBe("canceled");
        }
      }
    }

    for (const invoice of invoices) {
      expect(Date.parse(invoice.updatedAt)).toBeGreaterThanOrEqual(Date.parse(invoice.createdAt));
    }

    expect(Date.parse(subscription.updatedAt)).toBeGreaterThanOrEqual(Date.parse(subscription.createdAt));
  }
}

function signedWebhook(
  fixture: ReturnType<typeof createFixture>,
  input: ConstructorParameters<typeof WebhookPayloadBuilder>[0]
) {
  return new WebhookPayloadBuilder(input).sign(fixture.webhookSecret);
}

describe("subscription API", () => {
  it("creates a basic subscription in trialing state", async () => {
    const fixture = createFixture({ provider: new MockPaymentProvider() });
    const api = new SubscriptionApiClient(fixture.app);
    const body = new SubscriptionRequestBuilder().withPlan("basic").build();

    const response = await api.create(body);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ plan: "basic", status: "trialing", customerId: "cust_001" });
    expect(fixture.provider).toMatchObject({ calls: [] });
  });

  it("charges pro immediately and persists a succeeded invoice", async () => {
    const provider = new MockPaymentProvider();
    const fixture = createFixture({ provider });

    const response = await request(fixture.app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().withPlan("pro").build());

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("active");
    expect(provider.calls).toEqual([
      expect.objectContaining({
        customerId: "cust_001",
        paymentMethodId: "pm_test_visa_4242",
        amount: 4900,
        currency: "USD",
        idempotencyKey: "sub_sub_001_initial"
      })
    ]);
    expect([...fixture.repositories.invoices.values()][0].status).toBe("succeeded");
    expect(fixture.repositories.findSubscription(response.body.id)?.status).toBe("active");
    expect(fixture.repositories.invoicesFor(response.body.id).some((invoice) => invoice.status === "succeeded")).toBe(true);

    const subscription = fixture.repositories.findSubscription(response.body.id)!;
    const invoice = fixture.repositories.invoicesFor(response.body.id)[0];
    expect(Date.parse(subscription.updatedAt)).toBeGreaterThanOrEqual(Date.parse(subscription.createdAt));
    expect(Date.parse(invoice.updatedAt)).toBeGreaterThanOrEqual(Date.parse(invoice.createdAt));
    expect(invoice.providerReference).toMatch(/^pay_/);
    expectLifecycleInvariants(fixture);
  });

  it("keeps a decline in past_due and records a failed invoice", async () => {
    const provider = new MockPaymentProvider();
    provider.setOutcome("declined");
    const fixture = createFixture({ provider });

    const response = await request(fixture.app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().withPlan("pro").build());

    expect(response.body.status).toBe("past_due");
    expect([...fixture.repositories.invoices.values()][0].status).toBe("failed");
  });

  it("records a pending invoice for a provider timeout", async () => {
    const provider = new MockPaymentProvider();
    provider.setOutcome("timeout");
    const fixture = createFixture({ provider });

    const response = await request(fixture.app)
      .post("/subscriptions")
      .send(new SubscriptionRequestBuilder().withPlan("pro").build());

    expect(response.body.status).toBe("trialing");
    expect([...fixture.repositories.invoices.values()][0].status).toBe("pending");
  });

  it("rejects unknown plans and missing required fields", async () => {
    const provider = new MockPaymentProvider();
    const fixture = createFixture({ provider });

    const unknownPlan = await request(fixture.app).post("/subscriptions").send({
      customer_id: "cust_001",
      plan: "enterprise",
      payment_method_id: "pm_test"
    });
    const inheritedPlan = await request(fixture.app).post("/subscriptions").send({
      customer_id: "cust_001",
      plan: "toString",
      payment_method_id: "pm_test_visa_4242"
    });
    const missingField = await request(fixture.app).post("/subscriptions").send({
      customer_id: "cust_001",
      plan: "basic"
    });
    const missingCustomer = await request(fixture.app).post("/subscriptions").send({
      plan: "basic",
      payment_method_id: "pm_test_visa_4242"
    });

    expect(unknownPlan.status).toBe(400);
    expect(inheritedPlan.status).toBe(400);
    expect(missingField.status).toBe(400);
    expect(missingCustomer.status).toBe(400);
    expect(provider.calls).toHaveLength(0);
    expect(fixture.repositories.subscriptions.size).toBe(0);
  });

  it("rejects an invalid payment method without calling the provider", async () => {
    const provider = new MockPaymentProvider();
    const fixture = createFixture({ provider });

    const response = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPaymentMethod("card_4242").withPlan("pro").build()
    );

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid payment_method_id");
    expect(provider.calls).toHaveLength(0);
    expect(fixture.repositories.subscriptions.size).toBe(0);
  });

  it("rejects unknown customers without calling the provider", async () => {
    const provider = new MockPaymentProvider();
    const fixture = createFixture({ provider });

    const response = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().forCustomer("cust_missing").withPlan("pro").build()
    );

    expect(response.status).toBe(404);
    expect(provider.calls).toHaveLength(0);
  });

  it("retrieves and cancels a subscription", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );

    const retrieved = await request(fixture.app).get(`/subscriptions/${created.body.id}`);
    const canceled = await request(fixture.app).post(`/subscriptions/${created.body.id}/cancel`);

    expect(retrieved.status).toBe(200);
    expect(canceled.status).toBe(200);
    expect(canceled.body.status).toBe("canceled");
  });

  it("rejects a repeated cancellation", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    await request(fixture.app).post(`/subscriptions/${created.body.id}/cancel`);

    const repeated = await request(fixture.app).post(`/subscriptions/${created.body.id}/cancel`);

    expect(repeated.status).toBe(409);
  });

  it("changes the plan without charging", async () => {
    const provider = new MockPaymentProvider();
    const fixture = createFixture({ provider });
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );

    const changed = await request(fixture.app)
      .post(`/subscriptions/${created.body.id}/change-plan`)
      .send({ plan: "pro" });
    const invalidChange = await request(fixture.app)
      .post(`/subscriptions/${created.body.id}/change-plan`)
      .send({ plan: "constructor" });

    expect(changed.status).toBe(200);
    expect(changed.body.plan).toBe("pro");
    expect(invalidChange.status).toBe(400);
    expect(fixture.repositories.findSubscription(created.body.id)?.plan).toBe("pro");
    expect(provider.calls).toHaveLength(0);
  });
});

describe("lifecycle state machine", () => {
  it("applies plan trial and price settings consistently", () => {
    expect(plans.basic).toEqual({ name: "basic", amount: 1000, trialDays: 7 });
    expect(plans.pro).toEqual({ name: "pro", amount: 4900, trialDays: 14 });

    const fixture = createFixture();
    expect(fixture.repositories.subscriptions.size).toBe(0);
  });

  it("maintains active and canceled persistence invariants", async () => {
    const activeFixture = createFixture();
    const activeCreated = await request(activeFixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("pro").build()
    );

    expect(activeFixture.repositories.findSubscription(activeCreated.body.id)?.status).toBe("active");
    expect(activeFixture.repositories.invoicesFor(activeCreated.body.id).some((invoice) => invoice.status === "succeeded")).toBe(true);
    expectLifecycleInvariants(activeFixture);

    const canceledFixture = createFixture();
    const canceledCreated = await request(canceledFixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    await request(canceledFixture.app).post(`/subscriptions/${canceledCreated.body.id}/cancel`);

    const invoice: Invoice = {
      id: "inv_no_reactivation", subscriptionId: canceledCreated.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    canceledFixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(canceledFixture, {
      eventId: "evt_no_reactivation", type: "payment.succeeded",
      subscriptionId: canceledCreated.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    await request(canceledFixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(canceledFixture.repositories.findSubscription(canceledCreated.body.id)?.status).toBe("canceled");
    expect(canceledFixture.repositories.findInvoice(invoice.id)?.status).toBe("pending");
    expectLifecycleInvariants(canceledFixture);
  });

  it("moves trialing to active after a successful first-charge webhook", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_trial_success", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_trial_success", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("active");
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("succeeded");
  });

  it("moves trialing to past_due after a failed first-charge webhook", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_trial_failed", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_trial_failed", type: "payment.failed",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("past_due");
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("failed");
  });

  it("moves active to past_due after a recurring charge fails", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("pro").build()
    );
    fixture.repositories.subscriptions.get(created.body.id)!.status = "active";

    const invoice: Invoice = {
      id: "inv_recurring_failed", subscriptionId: created.body.id, amount: 4900, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_recurring_failed", type: "payment.failed",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 4900, sequence: 2
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("past_due");
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("failed");
  });

  it("returns past_due to active after one successful retry", async () => {
    const provider = new MockPaymentProvider();
    provider.setOutcome("succeeded");
    const fixture = createFixture({ provider });
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    fixture.repositories.subscriptions.get(created.body.id)!.status = "past_due";

    await request(fixture.app).post(`/retry/${created.body.id}`);

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toEqual(expect.objectContaining({
      customerId: "cust_001",
      paymentMethodId: "pm_test_visa_4242",
      amount: 1000,
      currency: "USD",
      idempotencyKey: "sub_001_inv_001"
    }));
    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("active");
    const invoices = fixture.repositories.invoicesFor(created.body.id);
    expect(invoices).toHaveLength(1);
    expect(invoices[0].status).toBe("succeeded");
  });

  it("allows every documented transition", () => {
    expect(transition("trialing", "trial_charge_succeeded")).toBe("active");
    expect(transition("trialing", "trial_charge_failed")).toBe("past_due");
    expect(transition("active", "recurring_charge_failed")).toBe("past_due");
    expect(transition("past_due", "retry_succeeded")).toBe("active");
    expect(transition("past_due", "retries_exhausted")).toBe("canceled");
    expect(transition("active", "cancel")).toBe("canceled");
    expect(transition("trialing", "cancel")).toBe("canceled");
  });

  it("rejects reactivation from canceled and trial_charge_failed from active", () => {
    expect(canTransition("canceled", "payment_succeeded")).toBe(false);
    expect(canTransition("active", "trial_charge_failed")).toBe(false);
  });

  it("cancels after configurable retry exhaustion", async () => {
    const provider = new MockPaymentProvider();
    provider.setOutcome("declined");
    const fixture = createFixture({ provider, retryLimit: 2 });
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );

    const invoice: Invoice = {
      id: "inv_retry", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "failed", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);
    fixture.repositories.subscriptions.get(created.body.id)!.status = "past_due";

    await request(fixture.app).post(`/retry/${created.body.id}`);
    const exhausted = await request(fixture.app).post(`/retry/${created.body.id}`);

    expect(exhausted.body.status).toBe("canceled");
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[0]).toEqual(expect.objectContaining({ amount: 1000, currency: "USD", customerId: "cust_001" }));
    expect(fixture.repositories.invoicesFor(created.body.id).every((invoice) => invoice.status === "failed")).toBe(true);
  });
});

describe("payment webhooks", () => {
  it("rejects invalid signatures before reading event business state", async () => {
    const fixture = createFixture();

    const response = await request(fixture.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", "forged")
      .set("Content-Type", "application/json")
      .send(Buffer.from("{}"));

    expect(response.status).toBe(401);
  });

  it("rejects unsupported signed webhook event types", async () => {
    const fixture = createFixture();
    const rawBody = Buffer.from(JSON.stringify({
      event_id: "evt_unknown_type",
      type: "payment.unknown",
      subscription_id: "sub_missing",
      invoice_id: "inv_missing",
      amount: 4900,
      currency: "USD",
      sequence: 1
    }));
    const signature = createHmac("sha256", fixture.webhookSecret).update(rawBody).digest("hex");

    const response = await request(fixture.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signature)
      .set("Content-Type", "application/json")
      .send(rawBody.toString("utf8"));

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("unsupported webhook event");
  });

  it("rejects signed webhooks for unknown subscriptions", async () => {
    const fixture = createFixture();
    const signed = signedWebhook(fixture, {
      eventId: "evt_unknown_subscription",
      type: "payment.succeeded",
      subscriptionId: "sub_missing",
      invoiceId: "inv_missing",
      sequence: 1
    });

    const response = await request(fixture.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature)
      .set("Content-Type", "application/json")
      .send(signed.rawBody.toString("utf8"));

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("subscription not found");
  });

  it("rejects signed webhooks for unknown invoices", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const signed = signedWebhook(fixture, {
      eventId: "evt_unknown_invoice",
      type: "payment.succeeded",
      subscriptionId: created.body.id,
      invoiceId: "inv_missing",
      sequence: 1
    });

    const response = await request(fixture.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature)
      .set("Content-Type", "application/json")
      .send(signed.rawBody.toString("utf8"));

    expect(response.status).toBe(404);
    expect(response.body.error).toBe("invoice not found");
  });

  it("rejects malformed signed payloads", async () => {
    const fixture = createFixture();
    const rawBody = Buffer.from("{not-json");
    const signature = createHmac("sha256", fixture.webhookSecret).update(rawBody).digest("hex");

    const response = await request(fixture.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signature)
      .set("Content-Type", "application/json")
      .send(rawBody.toString("utf8"));

    expect(response.status).toBe(400);
  });

  it("rejects signed payloads with missing sequence or invalid shape", async () => {
    const fixture = createFixture();
    const payloads = [
      {
        event_id: "evt_missing_sequence",
        type: "payment.succeeded",
        subscription_id: "sub_001",
        invoice_id: "inv_001",
        amount: 1000,
        currency: "USD"
      },
      null
    ];

    for (const payload of payloads) {
      const rawBody = Buffer.from(JSON.stringify(payload));
      const signature = createHmac("sha256", fixture.webhookSecret).update(rawBody).digest("hex");
      const response = await request(fixture.app)
        .post("/webhooks/payment-provider")
        .set("X-Provider-Signature", signature)
        .set("Content-Type", "application/json")
        .send(rawBody.toString("utf8"));

      expect(response.status).toBe(400);
    }

    expect(fixture.repositories.webhookEvents.size).toBe(0);
  });

  it("processes a success webhook once and ignores the duplicate", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_001", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_success", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });

    const first = await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));
    const second = await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(first.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(fixture.repositories.invoicesFor(created.body.id)).toHaveLength(1);
    expect(fixture.repositories.webhookEvents.size).toBe(1);
    expect(fixture.repositories.auditFor(created.body.id)).toHaveLength(1);
    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("active");
  });

  it("persists recurring success for an already active subscription", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("pro").build()
    );
    const invoice: Invoice = {
      id: "inv_recurring_success", subscriptionId: created.body.id, amount: 4900, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_recurring_success", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 4900, sequence: 1
    });
    const response = await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature)
      .set("Content-Type", "application/json")
      .send(signed.rawBody.toString("utf8"));

    expect(response.body.applied).toBe(true);
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("succeeded");
    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("active");
  });

  it("rejects an invoice belonging to a different subscription", async () => {
    const fixture = createFixture();
    const first = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const second = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_other_subscription", subscriptionId: second.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_cross_subscription", type: "payment.succeeded",
      subscriptionId: first.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    const response = await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature)
      .set("Content-Type", "application/json")
      .send(signed.rawBody.toString("utf8"));

    expect(response.status).toBe(404);
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("pending");
    expect(fixture.repositories.findSubscription(first.body.id)?.status).toBe("trialing");
    expect(fixture.repositories.webhookEvents.has("evt_cross_subscription")).toBe(false);
  });

  it("rejects webhook amounts that do not match the invoice", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_wrong_amount", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_wrong_amount", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 4900, sequence: 1
    });
    const response = await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature)
      .set("Content-Type", "application/json")
      .send(signed.rawBody.toString("utf8"));

    expect(response.status).toBe(400);
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("pending");
    expect(fixture.repositories.webhookEvents.has("evt_wrong_amount")).toBe(false);
  });

  it("rejects webhook currencies outside the supported currency", async () => {
    const fixture = createFixture();
    const rawBody = Buffer.from(JSON.stringify({
      event_id: "evt_wrong_currency",
      type: "payment.succeeded",
      subscription_id: "sub_001",
      invoice_id: "inv_001",
      amount: 1000,
      currency: "EUR",
      sequence: 1
    }));
    const signature = createHmac("sha256", fixture.webhookSecret).update(rawBody).digest("hex");
    const response = await request(fixture.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signature)
      .set("Content-Type", "application/json")
      .send(rawBody.toString("utf8"));

    expect(response.status).toBe(400);
    expect(fixture.repositories.webhookEvents.size).toBe(0);
  });

  it("does not let an older success regress a failed invoice", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_stale_success", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const failure = signedWebhook(fixture, {
      eventId: "evt_failed_first", type: "payment.failed",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 2
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", failure.signature).set("Content-Type", "application/json").send(failure.rawBody.toString("utf8"));

    const success = signedWebhook(fixture, {
      eventId: "evt_stale_success", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", success.signature).set("Content-Type", "application/json").send(success.rawBody.toString("utf8"));

    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("past_due");
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("failed");
  });

  it("does not let a failed webhook regress a succeeded invoice", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_002", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const success = signedWebhook(fixture, {
      eventId: "evt_ok", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", success.signature).set("Content-Type", "application/json").send(success.rawBody.toString("utf8"));

    const failure = signedWebhook(fixture, {
      eventId: "evt_late_failure", type: "payment.failed",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 2
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", failure.signature).set("Content-Type", "application/json").send(failure.rawBody.toString("utf8"));

    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("active");
    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("succeeded");
  });

  it("ignores every webhook for a canceled subscription", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    await request(fixture.app).post(`/subscriptions/${created.body.id}/cancel`);
    const invoice: Invoice = {
      id: "inv_cancel", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_canceled", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 1
    });
    const response = await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(response.body.applied).toBe(false);
    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("canceled");
  });

  it("does not charge the provider again when an initial invoice webhook is replayed", async () => {
    const provider = new MockPaymentProvider();
    const fixture = createFixture({ provider });
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("pro").build()
    );
    const invoice = [...fixture.repositories.invoices.values()].find((entry) => entry.subscriptionId === created.body.id)!;

    const signed = signedWebhook(fixture, {
      eventId: "evt_initial_replay", type: "payment.succeeded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 4900, sequence: 1
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(provider.calls).toHaveLength(1);
    expect(fixture.repositories.invoicesFor(created.body.id)).toHaveLength(1);
  });

  it("records refunds without changing the lifecycle state", async () => {
    const fixture = createFixture();
    const created = await request(fixture.app).post("/subscriptions").send(
      new SubscriptionRequestBuilder().withPlan("basic").build()
    );
    const invoice: Invoice = {
      id: "inv_refund", subscriptionId: created.body.id, amount: 1000, currency: "USD",
      status: "succeeded", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    fixture.repositories.invoices.set(invoice.id, invoice);

    const signed = signedWebhook(fixture, {
      eventId: "evt_refund", type: "payment.refunded",
      subscriptionId: created.body.id, invoiceId: invoice.id, amount: 1000, sequence: 2
    });
    await request(fixture.app).post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signed.signature).set("Content-Type", "application/json").send(signed.rawBody.toString("utf8"));

    expect(fixture.repositories.findInvoice(invoice.id)?.status).toBe("refunded");
    expect(fixture.repositories.findSubscription(created.body.id)?.status).toBe("trialing");
  });
});
