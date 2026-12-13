import express from "express";
import type { PaymentProvider } from "../ports/payment-provider.js";
import { SubscriptionService } from "../application/subscription-service.js";
import { WebhookService } from "../application/webhook-service.js";
import type { SqliteDatabase } from "../infrastructure/database/database.js";
import { SqliteCustomerRepository } from "../infrastructure/repositories/sqlite-customer-repository.js";
import { SqliteSubscriptionRepository } from "../infrastructure/repositories/sqlite-subscription-repository.js";
import { createSubscriptionRouter } from "./routes/subscriptions.js";
import { createWebhookRouter } from "./routes/webhooks.js";

export interface AppDependencies {
  database: SqliteDatabase;
  paymentProvider: PaymentProvider;
  webhookSecret?: string;
}

export function createApp(dependencies: AppDependencies): express.Express {
  const app = express();
  const subscriptionRepository = new SqliteSubscriptionRepository(
    dependencies.database,
  );
  const subscriptionService = new SubscriptionService(
    new SqliteCustomerRepository(dependencies.database),
    subscriptionRepository,
    dependencies.paymentProvider,
  );
  const webhookService = new WebhookService(subscriptionRepository);

  if (dependencies.webhookSecret?.trim()) {
    app.use(
      "/webhooks",
      createWebhookRouter(webhookService, dependencies.webhookSecret),
    );
  }

  app.use(express.json());
  app.use("/subscriptions", createSubscriptionRouter(subscriptionService));
  return app;
}
