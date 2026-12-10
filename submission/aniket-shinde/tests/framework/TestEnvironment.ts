import { createApp } from '../../src/app';
import { BillingService } from '../../src/billingService';
import { Store } from '../../src/store';
import type { SubscriptionStatus } from '../../src/subscription';
import { ApiClient } from './ApiClient';
import { BillingDb } from './BillingDb';
import { SubscriptionRequestBuilder } from './builders';
import { InvariantChecker } from './InvariantChecker';
import { MockPaymentProvider } from './MockPaymentProvider';
import { WebhookSimulator } from './WebhookSimulator';

export const WEBHOOK_SECRET = 'whsec_test_secret';

/** Factory + fixture: a brand-new, fully isolated world (store, provider mock, clock, app) per test. */
export class TestEnvironment {
  readonly store = new Store();
  readonly provider = new MockPaymentProvider();
  readonly api: ApiClient;
  readonly webhooks: WebhookSimulator;
  readonly db: BillingDb;
  readonly invariants: InvariantChecker;
  private clock = Date.parse('2026-01-01T00:00:00Z');

  private constructor(opts: { maxRetries?: number }) {
    ['cust_001', 'cust_002'].forEach((id) => this.store.customers.add(id));
    const service = new BillingService({
      store: this.store, provider: this.provider, webhookSecret: WEBHOOK_SECRET, maxRetries: opts.maxRetries,
      now: () => new Date((this.clock += 1000)), // deterministic, strictly increasing
    });
    this.api = new ApiClient(createApp(service));
    this.webhooks = new WebhookSimulator(this.api, WEBHOOK_SECRET);
    this.db = new BillingDb(this.store);
    this.invariants = new InvariantChecker(this.api, this.db, this.provider);
  }

  static create(opts: { maxRetries?: number } = {}) { return new TestEnvironment(opts); }

  /** Fault injection: the next `times` audit-log writes fail, simulating a DB error in the middle of an operation. */
  failAuditWrites(times = 1) {
    const audit = this.store.audit;
    const original = audit.add.bind(audit);
    let remaining = times;
    audit.add = (entry) => {
      if (remaining > 0) { remaining--; throw new Error('simulated DB failure'); }
      original(entry);
    };
  }

  /** Drives a pro subscription into `status` through the real API, then clears the provider call log. */
  async subscriptionIn(status: SubscriptionStatus): Promise<string> {
    const res = await this.api.createSubscription(SubscriptionRequestBuilder.aSubscription().onPlan('pro').build());
    const id: string = res.body.id;
    if (status === 'active') { this.provider.willSucceed(); await this.api.runBilling(id); }
    if (status === 'past_due') { this.provider.willDecline(); await this.api.runBilling(id); }
    if (status === 'canceled') await this.api.cancel(id);
    this.provider.reset();
    return id;
  }
}
