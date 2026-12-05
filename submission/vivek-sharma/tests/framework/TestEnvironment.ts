import { afterEach, beforeEach } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../src/app';
import { createDatabase, type Db } from '../../src/db/connection';
import type { SubscriptionStatus } from '../../src/stateMachine';
import { customer, subscriptionRequest, webhook, type WebhookPayload } from './builders';
import { FakeClock, MockPaymentProvider, SpyNotifier } from './doubles';
import { WebhookSimulator } from './WebhookSimulator';
import { ApiClient } from './ApiClient';
import { Repositories } from './repositories';
import { DbAssertions, InvariantAssertions } from './assertions';

export const TEST_WEBHOOK_SECRET = 'whsec_test_secret';

/**
 * Test fixture / environment. One instance per test => fresh in-memory DB, fresh doubles,
 * fresh clock. That isolation is how stale data and false positives are avoided.
 */
export class TestEnvironment {
  readonly db: Db;
  readonly app: Express;
  readonly provider = new MockPaymentProvider();
  readonly clock = new FakeClock();
  readonly notifier = new SpyNotifier();
  readonly webhooks = new WebhookSimulator(TEST_WEBHOOK_SECRET);
  readonly api: ApiClient;
  readonly repos: Repositories;
  readonly dbAssert: DbAssertions;
  readonly invariants: InvariantAssertions;

  private constructor() {
    this.db = createDatabase();
    this.app = createApp({
      db: this.db,
      provider: this.provider,
      clock: this.clock,
      notifier: this.notifier,
      webhookSecret: TEST_WEBHOOK_SECRET,
    });
    this.api = new ApiClient(this.app);
    this.repos = new Repositories(this.db);
    this.dbAssert = new DbAssertions(this.repos);
    this.invariants = new InvariantAssertions(this.repos);
  }

  /** Builds an environment with the default customer (`cust_001`) seeded. */
  static create(): TestEnvironment {
    const env = new TestEnvironment();
    customer().seed(env.db);
    return env;
  }

  teardown(): void {
    this.db.close();
  }

  // ---- Scenario helpers: always drive the SUT through its real API / webhook path ----

  /** Creates a subscription through the API and returns its id (fails fast if setup is rejected). */
  async createSubscription(plan: 'basic' | 'pro' = 'pro'): Promise<string> {
    const res = await this.api.createSubscription(subscriptionRequest().onPlan(plan).build());
    if (res.status !== 201) throw new Error(`setup failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.id as string;
  }

  /** Delivers a correctly signed webhook. */
  deliver(payload: WebhookPayload) {
    return this.api.deliverWebhook(this.webhooks.signed(payload));
  }

  /**
   * Returns a `pro` subscription driven (via real API/webhook calls) into `state`.
   * No provider calls are made, so tests can assert on provider interaction afterwards.
   */
  async subscriptionIn(state: SubscriptionStatus): Promise<string> {
    const id = await this.createSubscription('pro');
    const sub = () => webhook().forSubscription(id);
    switch (state) {
      case 'trialing':
        return id;
      case 'active':
        await this.mustSucceed(this.deliver(sub().succeeded().build()));
        return id;
      case 'past_due':
        await this.mustSucceed(this.deliver(sub().failed().build()));
        return id;
      case 'canceled':
        await this.mustSucceed(this.api.cancelSubscription(id));
        return id;
    }
  }

  private async mustSucceed(res: PromiseLike<{ status: number; body: unknown }>): Promise<void> {
    const r = await res;
    if (r.status !== 200) throw new Error(`setup failed: ${r.status} ${JSON.stringify(r.body)}`);
  }
}

/**
 * Registers per-test setup/teardown and returns an accessor.
 * Usage inside a describe block: `const env = useTestEnvironment();` then `env().api...`
 */
export function useTestEnvironment(): () => TestEnvironment {
  let current: TestEnvironment | undefined;
  beforeEach(() => {
    current = TestEnvironment.create();
  });
  afterEach(() => {
    current?.teardown();
    current = undefined;
  });
  return () => {
    if (!current) throw new Error('useTestEnvironment(): accessed outside a running test');
    return current;
  };
}
