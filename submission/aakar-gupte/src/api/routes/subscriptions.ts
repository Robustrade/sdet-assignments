
import { Router } from "express";
import type { Request, Response } from "express";
import type { SubscriptionService } from "../../application/subscription-service.js";

interface SubscriptionRequestBody {
  customer_id: string;
  plan: string;
  payment_method_id: string;
}

function isRequestBody(body: unknown): body is SubscriptionRequestBody {
  if (typeof body !== "object" || body === null) {
    return false;
  }

  const requestBody = body as Record<string, unknown>;

  return (
    typeof requestBody.customer_id === "string" &&
    requestBody.customer_id.trim().length > 0 &&
    typeof requestBody.plan === "string" &&
    requestBody.plan.trim().length > 0 &&
    typeof requestBody.payment_method_id === "string" &&
    requestBody.payment_method_id.trim().length > 0
  );
}

export function createSubscriptionRouter(service: SubscriptionService): Router {
  const router = Router();

  router.get("/:id", (request: Request, response: Response) => {
    const id = request.params.id;
    if (typeof id !== "string") {
      response.status(404).json({ error: "SUBSCRIPTION_NOT_FOUND" });
      return;
    }

    const subscription = service.getById(id);

    if (subscription === null) {
      response.status(404).json({ error: "SUBSCRIPTION_NOT_FOUND" });
      return;
    }

    response.status(200).json({
      id: subscription.id,
      planId: subscription.planId,
      status: subscription.status,
    });
  });

  router.post("/:id/cancel", (request: Request, response: Response) => {
    const id = request.params.id;
    if (typeof id !== "string") {
      response.status(404).json({ error: "SUBSCRIPTION_NOT_FOUND" });
      return;
    }

    const result = service.cancel(id);

    if (result.kind === "canceled") {
      response.status(200).json(result);
      return;
    }

    const status = result.error === "SUBSCRIPTION_NOT_FOUND" ? 404 : 409;
    response.status(status).json({ error: result.error });
  });

  router.post("/", async (request: Request, response: Response) => {
    if (!isRequestBody(request.body)) {
      response.status(400).json({ error: "INVALID_REQUEST" });
      return;
    }

    const result = await service.create({
      customerId: request.body.customer_id,
      planId: request.body.plan,
      paymentMethodId: request.body.payment_method_id,
    });

    if (result.kind === "rejected") {
      const status = result.error === "CUSTOMER_NOT_FOUND" ? 404 : 400;
      response.status(status).json({ error: result.error });
      return;
    }

    response.status(201).json(result);
  });

  return router;
}
