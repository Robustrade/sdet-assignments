import { createHmac, timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import type { Request, Response } from "express";
import type {
  WebhookEventInput,
  WebhookService,
} from "../../application/webhook-service.js";

type WebhookPayload = {
  event_id: string;
  type: WebhookEventInput["type"];
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
};

function isWebhookPayload(value: unknown): value is WebhookPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const payload = value as Record<string, unknown>;
  return (
    typeof payload.event_id === "string" &&
    payload.event_id.trim().length > 0 &&
    (payload.type === "payment.succeeded" ||
      payload.type === "payment.failed" ||
      payload.type === "payment.refunded") &&
    typeof payload.subscription_id === "string" &&
    payload.subscription_id.trim().length > 0 &&
    typeof payload.invoice_id === "string" &&
    payload.invoice_id.trim().length > 0 &&
    typeof payload.amount === "number" &&
    Number.isSafeInteger(payload.amount) &&
    payload.amount >= 0 &&
    typeof payload.currency === "string" &&
    payload.currency.trim().length > 0
  );
}

function hasValidSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (signature === undefined || !/^[\da-f]{64}$/i.test(signature)) {
    return false;
  }

  const received = Buffer.from(signature, "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();

  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}

export function createWebhookRouter(
  service: WebhookService,
  secret: string,
): Router {
  const router = Router();

  router.post(
    "/payment-provider",
    express.raw({ type: "application/json" }),
    (request: Request, response: Response) => {
      const signature = request.get("X-Provider-Signature");
      if (signature === undefined || !/^[\da-f]{64}$/i.test(signature)) {
        response.status(401).json({ error: "INVALID_WEBHOOK_SIGNATURE" });
        return;
      }

      if (!Buffer.isBuffer(request.body)) {
        response.status(400).json({ error: "INVALID_WEBHOOK_PAYLOAD" });
        return;
      }

      if (!hasValidSignature(request.body, signature, secret)) {
        response.status(401).json({ error: "INVALID_WEBHOOK_SIGNATURE" });
        return;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(request.body.toString("utf8"));
      } catch {
        response.status(400).json({ error: "INVALID_WEBHOOK_PAYLOAD" });
        return;
      }

      if (!isWebhookPayload(payload)) {
        response.status(400).json({ error: "INVALID_WEBHOOK_PAYLOAD" });
        return;
      }

      const event: WebhookEventInput = {
        eventId: payload.event_id,
        type: payload.type,
        subscriptionId: payload.subscription_id,
        invoiceId: payload.invoice_id,
        amountMinorUnits: payload.amount,
        currency: payload.currency,
      };

      try {
        const result = service.process(event);

        if (result.kind === "rejected") {
          response
            .status(result.reason === "invoice_not_found" ? 404 : 400)
            .json({ error: result.reason });
          return;
        }

        response.status(200).json(result);
      } catch {
        response.status(500).json({ error: "WEBHOOK_PROCESSING_FAILED" });
      }
    },
  );

  return router;
}
