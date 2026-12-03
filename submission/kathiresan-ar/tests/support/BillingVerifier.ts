import { expect } from 'vitest';
import type { PlanCatalog } from '../../src/domain/plans';
import type { InvoiceStatus, SubscriptionStatus } from '../../src/domain/types';
import type { Repositories } from '../../src/persistence/repositories';
import type { FakePaymentProvider } from './FakePaymentProvider';
import type { SubscriptionApiClient } from './SubscriptionApiClient';

/**
 * Assertion layer. Reads persisted state through repositories and compares it
 * with what the API returns, so tests describe expectations, not queries.
 */
export class BillingVerifier {
  constructor(
    private readonly api: SubscriptionApiClient,
    private readonly repos: Repositories,
    private readonly plans: PlanCatalog,
    private readonly provider: FakePaymentProvider,
  ) {}

  /** Status seen through the API and status stored in the DB must both match. */
  async subscriptionIs(id: string, status: SubscriptionStatus): Promise<void> {
    const res = await this.api.getSubscription(id);
    expect(res.status, 'GET /subscriptions/:id').toBe(200);
    expect(res.body.status, 'status via API').toBe(status);
    expect(this.repos.subscriptions.findById(id)?.status, 'status in DB').toBe(status);
  }

  invoiceStatuses(subscriptionId: string): InvoiceStatus[] {
    return this.repos.invoices.listForSubscription(subscriptionId).map((i) => i.status);
  }

  auditTrail(subscriptionId: string): string[] {
    return this.repos.auditLog.listFor(subscriptionId).map((e) => `${e.fromStatus ?? '∅'}->${e.toStatus}`);
  }

  nothingPersisted(): void {
    expect(this.repos.subscriptions.count(), 'subscription rows').toBe(0);
  }

  providerNotCalled(): void {
    expect(this.provider.calls, 'payment provider calls').toHaveLength(0);
  }

  /** Cross-table invariants. Called after every step in the lifecycle tests. */
  async holdsInvariants(subscriptionId: string): Promise<void> {
    const sub = this.repos.subscriptions.findById(subscriptionId);
    expect(sub, 'subscription row exists').toBeDefined();
    if (!sub) return;

    const invoices = this.repos.invoices.listForSubscription(sub.id);
    const audit = this.repos.auditLog.listFor(sub.id);
    const plan = this.plans.get(sub.plan);

    // 1. API and DB agree
    const api = await this.api.getSubscription(sub.id);
    expect(api.body.status, 'API status == DB status').toBe(sub.status);
    expect(api.body.plan, 'API plan == DB plan').toBe(sub.plan);

    // 2. active needs a successful payment on record
    if (sub.status === 'active') {
      const settled = invoices.filter((i) => i.status === 'paid' || i.status === 'refunded');
      expect(settled.length, 'active subscription has at least one paid invoice').toBeGreaterThan(0);
    }

    // 3. canceled_at only for canceled
    if (sub.status === 'canceled') expect(sub.canceledAt, 'canceled_at set').not.toBeNull();
    else expect(sub.canceledAt, 'canceled_at null while not canceled').toBeNull();

    // 4. audit log is one unbroken chain ending in the current status
    expect(audit.length, 'audit log has entries').toBeGreaterThan(0);
    expect(audit[0].fromStatus, 'first audit entry starts from nothing').toBeNull();
    audit.slice(1).forEach((entry, i) => {
      expect(entry.fromStatus, `audit entry ${entry.seq} continues the chain`).toBe(audit[i].toStatus);
    });
    expect(audit.at(-1)!.toStatus, 'last audit entry == current status').toBe(sub.status);

    // 5. never more than one charge in flight
    expect(invoices.filter((i) => i.status === 'pending').length, 'pending invoices').toBeLessThanOrEqual(1);

    // 6. plan price applied consistently
    for (const inv of invoices) {
      expect({ amount: inv.amount, currency: inv.currency }, `invoice ${inv.id} priced per plan`).toEqual(plan.price);
    }

    // 7. charge ids present for paid invoices and never reused
    const chargeIds = invoices.filter((i) => i.status === 'paid' || i.status === 'refunded').map((i) => i.providerChargeId);
    expect(chargeIds.every(Boolean), 'paid invoices carry a provider charge id').toBe(true);
    expect(new Set(chargeIds).size, 'no duplicated provider charge ids').toBe(chargeIds.length);

    // 8. timestamps make sense
    expect(sub.updatedAt >= sub.createdAt, 'updated_at >= created_at').toBe(true);
    for (const inv of invoices) {
      expect(inv.createdAt >= sub.createdAt, `invoice ${inv.id} not older than subscription`).toBe(true);
    }
  }
}
