import type { Agent, Response } from "supertest";
import type { CreateSubscriptionPayload } from "../builder/SubscriptionBuilder.js";
import { ENDPOINTS } from "../src/config/endpoints.js";
import type { Subscription } from "../src/types/billing.types.js";

export class SubscriptionsApi {
  constructor(private request: Agent) {}

  async create(payload: CreateSubscriptionPayload): Promise<Response> {
    return this.request.post(ENDPOINTS.SUBSCRIPTIONS).send(payload);
  }

  async getById(subscriptionId: string): Promise<Response> {
    return this.request.get(ENDPOINTS.SUBSCRIPTION(subscriptionId));
  }

  async cancel(subscriptionId: string): Promise<Response> {
    return this.request.post(ENDPOINTS.CANCEL_SUBSCRIPTION(subscriptionId));
  }

  async changePlan(subscriptionId: string, plan: string): Promise<Response> {
    return this.request
      .post(ENDPOINTS.CHANGE_SUBSCRIPTION_PLAN(subscriptionId))
      .send({ plan });
  }

  async createAndGet(
    payload: CreateSubscriptionPayload
  ): Promise<Subscription> {
    const response = await this.create(payload);
    return response.body as Subscription;
  }
}
