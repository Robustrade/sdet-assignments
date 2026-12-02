import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import type { PaymentProvider } from "../providers/PaymentProvider.js";
import {
  ServiceError,
  SubscriptionService,
} from "../services/SubscriptionService.js";

export interface AppDependencies {
  database: Database.Database;
  paymentProvider: PaymentProvider;
  webhookSecret: string;
}

export function createApp(dependencies: AppDependencies): Express {
  const app = express();
  const service = new SubscriptionService(
    dependencies.database,
    dependencies.paymentProvider
  );

  app.post(
    "/webhooks/payment-provider",
    express.raw({ type: "application/json" }),
    (request: Request, response: Response) => {
      const rawBody = request.body as Buffer;
      const signature = request.header("X-Provider-Signature") ?? "";
      const expected = createHmac("sha256", dependencies.webhookSecret)
        .update(rawBody)
        .digest("hex");
      const suppliedBuffer = Buffer.from(signature);
      const expectedBuffer = Buffer.from(expected);

      if (
        suppliedBuffer.length !== expectedBuffer.length ||
        !timingSafeEqual(suppliedBuffer, expectedBuffer)
      ) {
        response.status(401).json({ error: "Invalid webhook signature" });
        return;
      }

      try {
        const payload = JSON.parse(rawBody.toString("utf8")) as unknown;
        if (!isWebhookPayload(payload)) {
          response.status(400).json({ error: "Malformed webhook payload" });
          return;
        }
        const result = service.processWebhook(payload);
        response.status(200).json({ status: result });
      } catch (error) {
        if (error instanceof SyntaxError) {
          response.status(400).json({ error: "Malformed JSON" });
          return;
        }
        handleError(error, response);
      }
    }
  );

  app.use(express.json());

  app.post("/subscriptions", async (request: Request, response: Response) => {
    try {
      const subscription = await service.create(
        request.body as {
          customer_id: string;
          plan: string;
          payment_method_id: string;
        }
      );
      response.status(201).json(subscription);
    } catch (error) {
      handleError(error, response);
    }
  });

  app.get("/subscriptions/:id", (request: Request, response: Response) => {
    const subscriptionId = request.params.id;
    if (typeof subscriptionId !== "string") {
      response.status(404).json({ error: "Subscription not found" });
      return;
    }
    const subscription = service.findById(subscriptionId);
    if (!subscription) {
      response.status(404).json({ error: "Subscription not found" });
      return;
    }
    response.status(200).json(subscription);
  });

  app.post(
    "/subscriptions/:id/cancel",
    (request: Request, response: Response) => {
      const subscriptionId = request.params.id;
      if (typeof subscriptionId !== "string") {
        response.status(404).json({ error: "Subscription not found" });
        return;
      }
      try {
        response.status(200).json(service.cancel(subscriptionId));
      } catch (error) {
        handleError(error, response);
      }
    }
  );

  app.post(
    "/subscriptions/:id/change-plan",
    (request: Request, response: Response) => {
      const subscriptionId = request.params.id;
      if (typeof subscriptionId !== "string") {
        response.status(404).json({ error: "Subscription not found" });
        return;
      }
      try {
        response
          .status(200)
          .json(service.changePlan(subscriptionId, request.body?.plan));
      } catch (error) {
        handleError(error, response);
      }
    }
  );

  return app;
}

function isWebhookPayload(value: unknown): value is {
  event_id: string;
  type: "payment.succeeded" | "payment.failed" | "payment.refunded";
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
} {
  if (!value || typeof value !== "object") {
    return false;
  }
  const payload = value as Record<string, unknown>;
  return (
    isNonEmptyString(payload.event_id) &&
    ["payment.succeeded", "payment.failed", "payment.refunded"].includes(
      String(payload.type)
    ) &&
    isNonEmptyString(payload.subscription_id) &&
    isNonEmptyString(payload.invoice_id) &&
    typeof payload.amount === "number" &&
    Number.isSafeInteger(payload.amount) &&
    payload.amount >= 0 &&
    isNonEmptyString(payload.currency)
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function handleError(error: unknown, response: Response): void {
  if (error instanceof ServiceError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  response.status(500).json({ error: "Internal server error" });
}
