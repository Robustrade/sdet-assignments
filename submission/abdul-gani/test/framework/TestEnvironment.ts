import type { Express } from 'express';
import { createApp } from '../../src/http/app';
import { createDatabase, Db } from '../../src/persistence/schema';
import { ApiClient } from './ApiClient';
import { assertInvariants } from './assertions/invariants';
import { aCustomer, CustomerSeed } from './builders/CustomerBuilder';
import { DbInspector } from './DbInspector';
import { FakeClock } from './FakeClock';
import { MockPaymentProvider } from './MockPaymentProvider';
import { Scenarios } from './Scenarios';
import { WebhookSimulator } from './WebhookSimulator';

export const TEST_START = new Date('2026-01-01T09:00:00.000Z');
export const WEBHOOK_SECRET = 'whsec_test_only_secret';

/**
 * One isolated world per test: fresh in-memory DB, fake clock, mock provider and app.
 * No shared state means no cleanup step and no order dependence between tests, and
 * no stale rows from an earlier test can make an assertion pass by accident.
 */
export class TestEnvironment {
  readonly db: Db;
  readonly clock: FakeClock;
  readonly provider: MockPaymentProvider;
  readonly app: Express;
  readonly api: ApiClient;
  readonly webhooks: WebhookSimulator;
  readonly inspector: DbInspector;
  /** Reusable preconditions ("given an active subscription…"). */
  readonly given: Scenarios;

  private constructor() {
    this.db = createDatabase();
    this.clock = new FakeClock(TEST_START);
    this.provider = new MockPaymentProvider();
    this.app = createApp({
      db: this.db,
      clock: this.clock,
      provider: this.provider,
      webhookSecret: WEBHOOK_SECRET,
      enableInternalRoutes: true,
    });
    this.api = new ApiClient(this.app);
    this.webhooks = new WebhookSimulator(this.app, WEBHOOK_SECRET);
    this.inspector = new DbInspector(this.db);
    this.given = new Scenarios(this);
  }

  static create(): TestEnvironment {
    return new TestEnvironment();
  }

  /** Seeding is the one place tests write to the DB directly: reference data the API cannot create. */
  seedCustomer(customer: CustomerSeed = aCustomer().build()): CustomerSeed {
    this.db.prepare('INSERT INTO customers (id, email) VALUES (?, ?)').run(customer.id, customer.email);
    for (const pm of customer.paymentMethodIds) {
      this.db.prepare('INSERT INTO payment_methods (id, customer_id) VALUES (?, ?)').run(pm, customer.id);
    }
    return customer;
  }

  /** Moves time forward and runs the scheduler tick, like a real day passing. */
  async advanceDaysAndBill(days: number): Promise<number> {
    this.clock.advanceDays(days);
    const res = await this.api.runBilling();
    if (res.status !== 200) throw new Error(`billing run failed with ${res.status}`);
    return res.body.processed;
  }

  async assertInvariants(): Promise<void> {
    await assertInvariants({ inspector: this.inspector, provider: this.provider, api: this.api });
  }
}

/**
 * Registers beforeEach/afterEach for a spec file: a fresh environment for every test,
 * and every invariant checked after every test. Returns a getter for the current one.
 */
export function useTestEnvironment(): () => TestEnvironment {
  let env: TestEnvironment | undefined;
  beforeEach(() => {
    env = TestEnvironment.create();
  });
  afterEach(async () => {
    await env?.assertInvariants();
    env?.db.close();
    env = undefined;
  });
  return () => {
    if (!env) throw new Error('useTestEnvironment(): no environment outside a test');
    return env;
  };
}
