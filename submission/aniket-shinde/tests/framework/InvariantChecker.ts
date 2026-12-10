import { expect } from 'vitest';
import { ApiClient } from './ApiClient';
import { BillingDb } from './BillingDb';
import { MockPaymentProvider } from './MockPaymentProvider';

/** Business invariants that must hold after EVERY step of any scenario. */
export class InvariantChecker {
  constructor(private readonly api: ApiClient, private readonly db: BillingDb, private readonly provider: MockPaymentProvider) {}

  async assertHolds(subId: string) {
    const api = (await this.api.getSubscription(subId)).body;
    const sub = this.db.subscription(subId)!;
    const invoices = this.db.invoices(subId);
    const audit = this.db.auditLog(subId);

    // persisted state always matches what the API reports
    expect(api.status, 'API status must equal persisted status').toBe(sub.status);
    expect(api.plan).toBe(sub.plan);

    // never `active` without at least one successful persisted payment
    if (sub.status === 'active') {
      expect(invoices.some((i) => i.status === 'paid' || i.status === 'refunded'), 'active needs >=1 successful payment').toBe(true);
    }

    // money is only ever "owed back" on a canceled subscription
    if (sub.status !== 'canceled') expect(invoices.filter((i) => i.status === 'refund_due')).toHaveLength(0);

    // no duplicate invoices; every provider charge maps to a distinct existing invoice (no double charge)
    const ids = this.db.allInvoices().map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = this.provider.calls.map((c) => c.idempotencyKey);
    expect(new Set(keys).size, 'same invoice charged twice').toBe(keys.length);
    keys.forEach((k) => expect(ids).toContain(k));

    // audit log is a coherent chain that ends at the current status; canceled is terminal
    expect(audit[0]?.kind).toBe('created');
    let cursor: string = audit[0]!.to!;
    let canceledAt = -1;
    audit.slice(1).forEach((e, idx) => {
      if (e.kind !== 'transition') return;
      expect(e.from, 'audit chain broken').toBe(cursor);
      cursor = e.to!;
      expect(canceledAt, 'transition recorded after cancellation').toBe(-1);
      if (cursor === 'canceled') canceledAt = idx;
    });
    expect(cursor).toBe(sub.status);

    // timestamps coherent
    audit.reduce((prev, e) => { expect(e.at >= prev).toBe(true); return e.at; }, sub.createdAt);
    invoices.forEach((i) => expect(i.createdAt >= sub.createdAt).toBe(true));
  }
}
