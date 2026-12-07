/**
 * Composition root: the one place where concrete implementations are chosen. Production would
 * pass a real provider adapter and SystemClock; the test Factory passes doubles. No class
 * inside src/ constructs its own collaborators.
 */
import { openDatabase, type Db } from './persistence/db';
import { Repositories } from './persistence/repositories';
import { PlanCatalog } from './domain/plans';
import { BillingEngine, DEFAULT_BILLING_CONFIG, type BillingConfig } from './billing/billing-engine';
import type { PaymentProvider } from './billing/payment-provider';
import { WebhookProcessor } from './webhooks/webhook-processor';
import { WebhookSignatureVerifier } from './webhooks/signature';
import { SubscriptionService } from './api/subscription-service';
import { createApp } from './api/app';
import { IdGenerator } from './shared/ids';
import { NO_FAULTS, type FaultInjector } from './shared/faults';
import { SystemClock, type Clock } from './shared/time';

export interface ServiceOptions {
  provider: PaymentProvider;
  webhookSecret: string;
  clock?: Clock;
  db?: Db;
  catalog?: PlanCatalog;
  faults?: FaultInjector;
  billingConfig?: BillingConfig;
}

export function buildService(options: ServiceOptions) {
  const db = options.db ?? openDatabase();
  const clock = options.clock ?? new SystemClock();
  const catalog = options.catalog ?? new PlanCatalog();
  const faults = options.faults ?? NO_FAULTS;
  const ids = new IdGenerator();
  const repos = new Repositories(db);

  const billing = new BillingEngine({
    db,
    repos,
    provider: options.provider,
    clock,
    catalog,
    ids,
    faults,
    config: options.billingConfig ?? DEFAULT_BILLING_CONFIG,
  });
  const webhooks = new WebhookProcessor({
    db,
    repos,
    billing,
    verifier: new WebhookSignatureVerifier(options.webhookSecret),
    clock,
    faults,
  });
  const subscriptions = new SubscriptionService({ db, repos, billing, catalog, clock, ids, faults });
  const app = createApp({ subscriptions, webhooks });

  return { app, db, repos, billing, catalog, close: () => db.close() };
}

export type Service = ReturnType<typeof buildService>;
