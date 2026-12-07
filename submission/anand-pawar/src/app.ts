import crypto from "node:crypto";
import express, { Request, Response } from "express";
import { Invoice, PlanName, plans, Subscription, WebhookEvent } from "./domain.js";
import { transition } from "./lifecycle.js";
import { MockPaymentProvider, PaymentProvider } from "./provider.js";
import { Repositories } from "./repositories.js";
import { recordHttpExchange } from "./execution-log.js";

export interface FixtureOptions {
  provider?: PaymentProvider;
  repositories?: Repositories;
  webhookSecret?: string;
  retryLimit?: number;
}

interface WebhookPayload {
  event_id: string;
  type: WebhookEvent["type"];
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: "USD";
  sequence: number;
}

function isPlanName(value: unknown): value is PlanName {
  return typeof value === "string" && Object.hasOwn(plans, value);
}

export function createFixture(options: FixtureOptions = {}) {
  const app = express();
  const provider = options.provider ?? new MockPaymentProvider();
  const repositories = options.repositories ?? new Repositories();
  const webhookSecret = options.webhookSecret ?? "test-webhook-secret";
  const retryLimit = options.retryLimit ?? 3;

  app.use((req, res, next) => {
    const startedAt = Date.now();
    let responseBody: unknown;

    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      responseBody = body;
      return originalJson(body);
    };

    const originalSend = res.send.bind(res);
    res.send = (body: unknown) => {
      if (Buffer.isBuffer(body)) {
        responseBody = body.toString("utf8");
      } else if (typeof body === "string") {
        try {
          responseBody = JSON.parse(body);
        } catch {
          responseBody = body;
        }
      } else {
        responseBody = body;
      }
      return originalSend(body);
    };

    res.on("finish", () => {
      let requestBody: unknown = req.body;
      if (Buffer.isBuffer(requestBody)) {
        requestBody = requestBody.toString("utf8");
      }

      const protocol = "http";
      const host = `localhost:${process.env.PORT ?? 3000}`;

      recordHttpExchange({
        durationMs: Date.now() - startedAt,
        method: req.method,
        url: `${protocol}://${host}${req.originalUrl}`,
        requestHeaders: req.headers,
        requestBody,
        status: res.statusCode,
        responseHeaders: res.getHeaders(),
        responseBody
      });
    });

    next();
  });

  app.use((req, res, next) => {
    if (req.path === "/webhooks/payment-provider") return next();
    return express.json()(req, res, next);
  });

  function now(): string {
    return new Date().toISOString();
  }

  function routeParam(req: Request): string {
    return Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  }

  function nextId(prefix: string): string {
    const count = prefix === "sub"
      ? repositories.subscriptions.size
      : prefix === "inv"
        ? repositories.invoices.size
        : repositories.audit.size;
    return `${prefix}_${(count + 1).toString().padStart(3, "0")}`;
  }

  function audit(subscription: Subscription, fromStatus: Subscription["status"], source: "api" | "webhook", eventId?: string): void {
    const id = nextId("audit");
    repositories.audit.set(id, {
      id,
      subscriptionId: subscription.id,
      fromStatus,
      toStatus: subscription.status,
      source,
      eventId,
      createdAt: now()
    });
  }

  app.post("/subscriptions", async (req: Request, res: Response) => {
    const { customer_id, plan, payment_method_id } = req.body ?? {};

    if (!customer_id) return res.status(400).json({ error: "customer_id is required" });
    if (!payment_method_id) return res.status(400).json({ error: "payment_method_id is required" });
    if (typeof payment_method_id !== "string" || !payment_method_id.startsWith("pm_test_")) {
      return res.status(400).json({ error: "invalid payment_method_id" });
    }
    if (!isPlanName(plan)) return res.status(400).json({ error: "unknown plan" });
    const knownCustomers = new Set(["cust_001"]);
    if (typeof customer_id !== "string" || !knownCustomers.has(customer_id)) {
      return res.status(404).json({ error: "unknown customer" });
    }

    const planName = plan;
    const timestamp = now();
    const subscription: Subscription = {
      id: nextId("sub"),
      customerId: customer_id,
      paymentMethodId: payment_method_id,
      plan: planName,
      status: plans[planName].trialDays > 0 ? "trialing" : "active",
      failureCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp
    };

    // This fixture treats pro as an immediate-charge plan and basic as a trial plan.
    if (plan === "pro") {
      const invoiceId = nextId("inv");
      const invoice: Invoice = {
        id: invoiceId,
        subscriptionId: subscription.id,
        amount: plans[planName].amount,
        currency: "USD",
        status: "pending",
        createdAt: timestamp,
        updatedAt: timestamp
      };
      repositories.invoices.set(invoiceId, invoice);

      const providerResult = await provider.charge({
        customerId: customer_id,
        paymentMethodId: payment_method_id,
        amount: plans[planName].amount,
        currency: "USD",
        idempotencyKey: `sub_${subscription.id}_initial`
      });
      invoice.providerReference = providerResult.providerReference;
      invoice.updatedAt = now();

      if (providerResult.outcome === "succeeded") {
        invoice.status = "succeeded";
        const from = subscription.status;
        subscription.status = "active";
        audit(subscription, from, "api");
      } else if (providerResult.outcome === "declined") {
        invoice.status = "failed";
        subscription.failureCount = 1;
        const from = subscription.status;
        subscription.status = "past_due";
        audit(subscription, from, "api");
      } else {
        invoice.status = "pending";
      }
    }

    repositories.subscriptions.set(subscription.id, subscription);
    return res.status(201).json(subscription);
  });

  app.get("/subscriptions/:id", (req: Request, res: Response) => {
    const subscription = repositories.findSubscription(routeParam(req));
    if (!subscription) return res.status(404).json({ error: "subscription not found" });
    return res.status(200).json(subscription);
  });

  app.post("/subscriptions/:id/cancel", (req: Request, res: Response) => {
    const subscription = repositories.findSubscription(routeParam(req));
    if (!subscription) return res.status(404).json({ error: "subscription not found" });

    if (subscription.status === "canceled") {
      return res.status(409).json({ error: "subscription is already canceled" });
    }

    const from = subscription.status;
    const next = transition(from, "cancel");
    if (!next) return res.status(409).json({ error: "invalid lifecycle transition" });
    subscription.status = next;
    subscription.updatedAt = now();
    audit(subscription, from, "api");
    return res.status(200).json(subscription);
  });

  app.post("/subscriptions/:id/change-plan", (req: Request, res: Response) => {
    const subscription = repositories.findSubscription(routeParam(req));
    if (!subscription) return res.status(404).json({ error: "subscription not found" });
    if (subscription.status === "canceled") return res.status(409).json({ error: "canceled subscription cannot change plan" });

    const plan = req.body?.plan;
    if (!isPlanName(plan)) return res.status(400).json({ error: "unknown plan" });

    subscription.plan = plan;
    subscription.updatedAt = now();
    return res.status(200).json(subscription);
  });

  app.post("/retry/:id", async (req: Request, res: Response) => {
    const subscription = repositories.findSubscription(routeParam(req));
    if (!subscription) return res.status(404).json({ error: "subscription not found" });
    if (subscription.status !== "past_due") return res.status(409).json({ error: "subscription is not past due" });

    const plan = plans[subscription.plan];
    const invoice: Invoice = {
      id: nextId("inv"),
      subscriptionId: subscription.id,
      amount: plan.amount,
      currency: "USD",
      status: "pending",
      createdAt: now(),
      updatedAt: now()
    };
    repositories.invoices.set(invoice.id, invoice);

    const result = await provider.charge({
      customerId: subscription.customerId,
      paymentMethodId: subscription.paymentMethodId,
      amount: plan.amount,
      currency: "USD",
      idempotencyKey: `${subscription.id}_${invoice.id}`
    });
    invoice.providerReference = result.providerReference;

    if (result.outcome === "succeeded") {
      invoice.status = "succeeded";
      const from = subscription.status;
      subscription.status = "active";
      subscription.failureCount = 0;
      subscription.updatedAt = now();
      audit(subscription, from, "api");
    } else if (result.outcome === "declined") {
      invoice.status = "failed";
      subscription.failureCount += 1;
      subscription.updatedAt = now();
      if (subscription.failureCount >= retryLimit) {
        const from = subscription.status;
        subscription.status = "canceled";
        audit(subscription, from, "api");
      }
    } else {
      invoice.status = "pending";
    }

    invoice.updatedAt = now();
    return res.status(200).json(subscription);
  });

  app.post("/webhooks/payment-provider", express.raw({ type: "application/json", limit: "1mb" }), (req: Request, res: Response) => {
    const signature = req.header("X-Provider-Signature") ?? "";
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
    const expected = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");

    if (signature !== expected) return res.status(401).json({ error: "invalid webhook signature" });

    let parsedPayload: unknown;

    try {
      parsedPayload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.status(400).json({ error: "malformed webhook payload" });
    }

    if (typeof parsedPayload !== "object" || parsedPayload === null || Array.isArray(parsedPayload)) {
      return res.status(400).json({ error: "malformed webhook payload" });
    }

    const fields = parsedPayload as Record<string, unknown>;
    if (
      typeof fields.event_id !== "string" || fields.event_id.trim().length === 0 ||
      typeof fields.type !== "string" ||
      typeof fields.subscription_id !== "string" || fields.subscription_id.trim().length === 0 ||
      typeof fields.invoice_id !== "string" || fields.invoice_id.trim().length === 0 ||
      typeof fields.amount !== "number" || !Number.isSafeInteger(fields.amount) || fields.amount <= 0 ||
      fields.currency !== "USD" ||
      typeof fields.sequence !== "number" || !Number.isSafeInteger(fields.sequence) || fields.sequence <= 0
    ) {
      return res.status(400).json({ error: "malformed webhook payload" });
    }
    if (!["payment.succeeded", "payment.failed", "payment.refunded"].includes(fields.type)) {
      return res.status(400).json({ error: "unsupported webhook event" });
    }

    const payload: WebhookPayload = {
      event_id: fields.event_id as string,
      type: fields.type as WebhookEvent["type"],
      subscription_id: fields.subscription_id as string,
      invoice_id: fields.invoice_id as string,
      amount: fields.amount as number,
      currency: "USD",
      sequence: fields.sequence as number
    };
    if (repositories.webhookEvents.has(payload.event_id)) return res.status(200).json({ received: true, duplicate: true });

    const subscription = repositories.findSubscription(payload.subscription_id);
    if (!subscription) return res.status(404).json({ error: "subscription not found" });
    const invoice = repositories.findInvoice(payload.invoice_id);
    if (!invoice) return res.status(404).json({ error: "invoice not found" });
    if (invoice.subscriptionId !== subscription.id) {
      return res.status(404).json({ error: "invoice not found for subscription" });
    }
    if (payload.amount !== invoice.amount || payload.currency !== invoice.currency) {
      return res.status(400).json({ error: "webhook payment does not match invoice" });
    }

    const sequence = payload.sequence;
    const priorEvents = [...repositories.webhookEvents.values()].filter((event) => event.invoiceId === invoice.id);
    const latestSequence = priorEvents.reduce((latest, event) => Math.max(latest, event.sequence), 0);

    repositories.webhookEvents.set(payload.event_id, {
      eventId: payload.event_id,
      type: payload.type,
      subscriptionId: payload.subscription_id,
      invoiceId: payload.invoice_id,
      sequence,
      receivedAt: now()
    });

    if (subscription.status === "canceled") {
      return res.status(200).json({ received: true, duplicate: false, applied: false });
    }
    if (sequence <= latestSequence) {
      return res.status(200).json({ received: true, duplicate: false, applied: false });
    }

    let applied = false;

    if (payload.type === "payment.refunded") {
      invoice.status = "refunded";
      invoice.updatedAt = now();
      audit(subscription, subscription.status, "webhook", payload.event_id);
      return res.status(200).json({ received: true, duplicate: false, applied: true });
    }

    if (payload.type === "payment.succeeded") {
      const from = subscription.status;
      const next = transition(from, "payment_succeeded");
      if (next) {
        invoice.status = "succeeded";
        invoice.eventId = payload.event_id;
        invoice.updatedAt = now();
        subscription.status = next;
        subscription.failureCount = 0;
        subscription.updatedAt = now();
        audit(subscription, from, "webhook", payload.event_id);
        applied = true;
      }
    } else if (payload.type === "payment.failed") {
      if (invoice.status === "succeeded") {
        return res.status(200).json({ received: true, duplicate: false, applied: false });
      }
      const from = subscription.status;
      const next = transition(from, "payment_failed");
      if (next) {
        invoice.status = "failed";
        invoice.eventId = payload.event_id;
        invoice.updatedAt = now();
        subscription.status = next;
        subscription.failureCount += 1;
        subscription.updatedAt = now();
        audit(subscription, from, "webhook", payload.event_id);
        applied = true;
      }
    }

    return res.status(200).json({ received: true, duplicate: false, applied });
  });

  app.get("/test/repositories", (_req: Request, res: Response) => {
    res.status(200).json({
      subscriptions: [...repositories.subscriptions.values()],
      invoices: [...repositories.invoices.values()],
      webhookEvents: [...repositories.webhookEvents.values()],
      audit: [...repositories.audit.values()]
    });
  });

  return { app, provider, repositories, webhookSecret, retryLimit };
}
