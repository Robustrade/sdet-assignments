import { afterEach, beforeEach } from 'vitest';
import { buildService, type Service } from '../../src/composition';
import { openDatabase } from '../../src/persistence/db';
import type { BillingConfig } from '../../src/billing/billing-engine';
import { SubscriptionApiClient } from './api-client';
import { FakePaymentProvider } from './fake-payment-provider';
import { FakeClock } from './fake-clock';
import { ScriptedFaultInjector } from './fault-injector';
import { WebhookSimulator } from './webhook-simulator';
import { PersistenceAssertions } from './assertions/persistence-assertions';
import { ProviderAssertions } from './assertions/provider-assertions';
import { InvariantChecker } from './assertions/invariant-checker';
import { aCustomer, type CustomerBuilder, type CustomerSeed } from './builders/customer-builder';
import { Journeys } from './journeys';

export const TEST_WEBHOOK_SECRET = 'whsec_test_only_secret';

/**
 * Everything one test needs, fully wired and isolated: fresh in-memory DB, fresh fake
 * provider, own clock, own fault injector. Nothing is shared between tests, so there is no
 * cleanup step to forget and no stale data to produce false positives.
 */
export class TestContext {
  readonly clock: FakeClock;
  readonly provider: FakePaymentProvider;
  readonly faults: ScriptedFaultInjector;
  readonly service: Service;
  readonly api: SubscriptionApiClient;
  readonly webhooks: WebhookSimulator;
  readonly db: PersistenceAssertions;
  readonly providerCalls: ProviderAssertions;
  readonly invariants: InvariantChecker;
  readonly journeys: Journeys;

  constructor(options: { billingConfig?: BillingConfig } = {}) {
    this.clock = new FakeClock();
    this.provider = new FakePaymentProvider();
    this.faults = new ScriptedFaultInjector();
    this.service = buildService({
      db: openDatabase(':memory:'),
      provider: this.provider,
      clock: this.clock,
      faults: this.faults,
      webhookSecret: TEST_WEBHOOK_SECRET,
      billingConfig: options.billingConfig,
    });
    this.api = new SubscriptionApiClient(this.service.app);
    this.webhooks = new WebhookSimulator(this.api, TEST_WEBHOOK_SECRET);
    this.db = new PersistenceAssertions(this.service.db, this.service.repos);
    this.providerCalls = new ProviderAssertions(this.provider);
    this.invariants = new InvariantChecker(this.service.repos, this.api, this.provider, this.service.catalog);
    this.journeys = new Journeys(this);
  }

  get repos() {
    return this.service.repos;
  }

  /** Seeds a customer (and payment methods) directly through the repositories. */
  seedCustomer(builder: CustomerBuilder = aCustomer()): CustomerSeed {
    const seed = builder.build();
    this.repos.customers.insert({ id: seed.id, name: seed.name, created_at: this.clock.now().toISOString() });
    for (const pm of seed.paymentMethods) {
      this.repos.customers.insertPaymentMethod({ id: pm.id, customer_id: seed.id, status: pm.status });
    }
    return seed;
  }

  /** Runs the billing scheduler at the current fake time (stands in for the cron job). */
  runScheduler(): Promise<void> {
    return this.service.billing.runDue();
  }

  close(): void {
    this.service.close();
  }
}

/** Factory: one call per test (`const ctx = TestContextFactory.create()` in beforeEach). */
export class TestContextFactory {
  private static readonly open: TestContext[] = [];

  static create(options?: ConstructorParameters<typeof TestContext>[0]): TestContext {
    const ctx = new TestContext(options);
    this.open.push(ctx);
    return ctx;
  }

  static closeAll(): void {
    while (this.open.length > 0) this.open.pop()!.close();
  }
}

/**
 * Spec-file hook: a fresh context before each test, closed after.
 *   const world = useTestContext();  …  const ctx = world();
 */
export function useTestContext(options?: ConstructorParameters<typeof TestContext>[0]): () => TestContext {
  let current: TestContext | undefined;
  beforeEach(() => {
    current = TestContextFactory.create(options);
  });
  afterEach(() => {
    TestContextFactory.closeAll();
    current = undefined;
  });
  return () => {
    if (!current) throw new Error('useTestContext() accessed outside a test');
    return current;
  };
}
