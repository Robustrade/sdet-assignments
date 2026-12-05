import express, { type Express } from 'express';
import type { Database } from 'better-sqlite3';
import type { Clock } from './clock';
import { billingRoutes } from './http/billingRoutes';
import { errorHandler } from './http/errors';
import { subscriptionRoutes } from './http/subscriptionRoutes';
import { webhookRoutes } from './http/webhookRoutes';
import type { PaymentProvider } from './payment/PaymentProvider';
import { BillingService } from './services/BillingService';
import { SubscriptionService } from './services/SubscriptionService';
import { WebhookService } from './services/WebhookService';

/** Everything the app depends on is injected (STRATEGY.md 8, Strategy / DI seam). */
export interface AppDeps {
  db: Database;
  paymentProvider: PaymentProvider;
  clock: Clock;
  webhookSecret: string;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.use(subscriptionRoutes(new SubscriptionService(deps.db, deps.paymentProvider, deps.clock)));
  app.use(billingRoutes(new BillingService(deps.db, deps.paymentProvider, deps.clock)));
  app.use(webhookRoutes(new WebhookService(deps.db, deps.clock), deps.webhookSecret));
  app.use(errorHandler);
  return app;
}
