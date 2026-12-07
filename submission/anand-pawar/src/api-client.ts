import { Application } from "express";
import request from "supertest";

export class SubscriptionApiClient {
  constructor(private readonly app: Application) {}

  create(body: object) {
    return request(this.app).post("/subscriptions").send(body);
  }

  get(id: string) {
    return request(this.app).get(`/subscriptions/${id}`);
  }

  cancel(id: string) {
    return request(this.app).post(`/subscriptions/${id}/cancel`);
  }

  changePlan(id: string, plan: "basic" | "pro") {
    return request(this.app).post(`/subscriptions/${id}/change-plan`).send({ plan });
  }

  webhook(rawBody: Buffer, signature: string) {
    return request(this.app)
      .post("/webhooks/payment-provider")
      .set("X-Provider-Signature", signature)
      .set("Content-Type", "application/json")
      .send(rawBody.toString("utf8"));
  }

  retry(id: string) {
    return request(this.app).post(`/retry/${id}`);
  }
}
