import type { Clock } from '../domain/clock';
import { PlanCatalog } from '../domain/plans';
import type { Database } from '../persistence/database';
import { createRepositories } from '../persistence/repositories';
import type { PaymentProvider } from '../provider/PaymentProvider';
import { BillingRules } from '../service/BillingRules';
import { SubscriptionService } from '../service/SubscriptionService';
import { WebhookProcessor } from '../service/WebhookProcessor';
import { createHttpApp } from './http';

export interface AppDependencies {
  db: Database;
  clock: Clock;
  provider: PaymentProvider;
  webhookSecret: string;
  plans?: PlanCatalog;
  maxPaymentAttempts?: number;
}

/** Composition root – the one place where the provider (real or fake) is injected. */
export function composeApp(deps: AppDependencies) {
  const plans = deps.plans ?? PlanCatalog.default();
  const repos = createRepositories(deps.db, deps.clock);
  const rules = new BillingRules(repos, plans, deps.clock, deps.maxPaymentAttempts ?? 3);
  const service = new SubscriptionService(deps.db, repos, plans, deps.provider, rules, deps.clock);
  const webhooks = new WebhookProcessor(deps.db, repos, rules);
  const http = createHttpApp({ service, webhooks, webhookSecret: deps.webhookSecret });
  return { http, service, webhooks, repos, plans };
}

export type ComposedApp = ReturnType<typeof composeApp>;
