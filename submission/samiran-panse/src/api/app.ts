import express, { type Request, type Response } from "express";
import type { SubscriptionService } from "../services/SubscriptionService";
import type { PaymentWebhookPayload } from "../services/SubscriptionService";
import { isValidWebhookSignature } from "./webhookSignature";

export function createApp(
  subscriptionService: SubscriptionService,
  webhookSecret: string
) {
  const app = express();

  // --------------------------------------------------
  // Webhook endpoint
  // Keep the raw body for HMAC signature validation.
  // --------------------------------------------------
  app.post(
    "/webhooks/payment",
    express.raw({ type: "application/json" }),
    async (req: Request, res: Response) => {
      const rawBody = req.body as Buffer;
      const signature = req.header("x-webhook-signature");

      if (!Buffer.isBuffer(rawBody)) {
        return res.status(400).json({
          error: "Expected application/json request body",
        });
      }

      const validSignature = isValidWebhookSignature(
        rawBody,
        signature,
        webhookSecret
      );

      if (!validSignature) {
        return res.status(401).json({
          error: "Invalid webhook signature",
        });
      }

      let payload: PaymentWebhookPayload;

      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return res.status(400).json({
          error: "Malformed JSON payload",
        });
      }

      try {
        const result = await subscriptionService.processWebhook(payload);

        return res.status(200).json(result);
      } catch (error) {
        return res.status(400).json({
          error:
            error instanceof Error
              ? error.message
              : "Webhook processing failed",
        });
      }
    }
  );

  // Parse JSON for regular API endpoints.
  app.use(express.json());

  // --------------------------------------------------
  // Create subscription
  // POST /subscriptions
  // --------------------------------------------------
  app.post("/subscriptions", async (req: Request, res: Response) => {
    try {
      const { customerId, plan, paymentMethodId } = req.body ?? {};

      if (
        typeof customerId !== "string" ||
        typeof plan !== "string" ||
        typeof paymentMethodId !== "string" ||
        customerId.trim() === "" ||
        paymentMethodId.trim() === ""
      ) {
        return res.status(400).json({
          error: "customerId, plan and paymentMethodId are required",
        });
      }

      const subscription = await subscriptionService.createSubscription({
        customerId,
        plan,
        paymentMethodId,
      });

      return res.status(201).json(subscription);
    } catch (error) {
      return res.status(400).json({
        error:
          error instanceof Error
            ? error.message
            : "Unable to create subscription",
      });
    }
  });

  // --------------------------------------------------
  // Get subscription
  // GET /subscriptions/:id
  // --------------------------------------------------
  app.get("/subscriptions/:id", (req: Request, res: Response) => {
    const routeParam = req.params.id;
    const subscriptionId = Array.isArray(routeParam)
      ? routeParam[0]
      : routeParam;

    if (!subscriptionId) {
      return res.status(400).json({
        error: "Subscription ID is required",
      });
    }

    const subscription =
      subscriptionService.getSubscription(subscriptionId);

    if (!subscription) {
      return res.status(404).json({
        error: "Subscription not found",
      });
    }

    return res.status(200).json(subscription);
  });

  // --------------------------------------------------
  // Cancel subscription
  // POST /subscriptions/:id/cancel
  // --------------------------------------------------
  app.post(
    "/subscriptions/:id/cancel",
    (req: Request, res: Response) => {
      const routeParam = req.params.id;
      const subscriptionId = Array.isArray(routeParam)
        ? routeParam[0]
        : routeParam;

      if (!subscriptionId) {
        return res.status(400).json({
          error: "Subscription ID is required",
        });
      }

      try {
        const subscription =
          subscriptionService.cancelSubscription(subscriptionId);

        return res.status(200).json(subscription);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Unable to cancel subscription";

        if (message.toLowerCase().includes("not found")) {
          return res.status(404).json({
            error: message,
          });
        }

        return res.status(409).json({
          error: message,
        });
      }
    }
  );

  return app;
}