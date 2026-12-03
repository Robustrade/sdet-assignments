import { composeApp, type ComposedApp } from '../../src/app/compose';
import { createDatabase, type Database } from '../../src/persistence/database';
import type { Repositories } from '../../src/persistence/repositories';
import { BillingVerifier } from './BillingVerifier';
import type { CustomerBuilder, CustomerSeed } from './builders';
import { FakePaymentProvider } from './FakePaymentProvider';
import { ManualClock } from './ManualClock';
import { SubscriptionApiClient } from './SubscriptionApiClient';
import { SubscriptionScenarios } from './SubscriptionScenarios';
import { WebhookSimulator } from './WebhookSimulator';

export const TEST_WEBHOOK_SECRET = 'whsec_test_only';
export const PRO_TRIAL_DAYS = 14;

/**
 * One fresh, isolated world per test: new in-memory DB, manual clock, fake provider,
 * the real app wired with them, plus the client/simulator/verifier on top.
 */
export class TestEnvironment {
  readonly db: Database;
  readonly clock = new ManualClock();
  readonly provider = new FakePaymentProvider();
  readonly app: ComposedApp;
  readonly api: SubscriptionApiClient;
  readonly webhooks: WebhookSimulator;
  readonly verify: BillingVerifier;
  readonly given: SubscriptionScenarios;

  private constructor() {
    this.db = createDatabase();
    this.app = composeApp({ db: this.db, clock: this.clock, provider: this.provider, webhookSecret: TEST_WEBHOOK_SECRET });
    this.api = new SubscriptionApiClient(this.app.http);
    this.webhooks = new WebhookSimulator(this.api, TEST_WEBHOOK_SECRET);
    this.verify = new BillingVerifier(this.api, this.app.repos, this.app.plans, this.provider);
    this.given = new SubscriptionScenarios(this);
  }

  static create(): TestEnvironment {
    return new TestEnvironment();
  }

  get repos(): Repositories {
    return this.app.repos;
  }

  seedCustomer(builder: CustomerBuilder): CustomerSeed {
    const customer = builder.build();
    this.repos.customers.insert(customer);
    return customer;
  }

  /** Simulates the scheduler firing the billing job for one subscription. */
  runBilling(subscriptionId: string) {
    return this.app.service.runBilling(subscriptionId);
  }

  endTrial(): void {
    this.clock.advanceDays(PRO_TRIAL_DAYS);
  }

  close(): void {
    this.db.close();
  }
}
