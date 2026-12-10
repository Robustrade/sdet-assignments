import { Store } from '../../src/store';

/** Read-only persistence facade used by assertions. Returns copies so tests can't mutate state. */
export class BillingDb {
  constructor(private readonly store: Store) {}

  subscription(id: string) {
    const s = this.store.subscriptions.find(id);
    return s ? { id: s.id, customerId: s.customerId, plan: s.plan, paymentMethodId: s.paymentMethodId, status: s.status, failedRetries: s.failedRetries, createdAt: s.createdAt.toISOString(), trialEndsAt: s.trialEndsAt?.toISOString() ?? null } : undefined;
  }
  subscriptionCount() { return this.store.subscriptions.list().length; }
  invoices(subId: string) { return this.store.invoices.forSubscription(subId).map((i) => ({ ...i })); }
  allInvoices() { return this.store.invoices.list().map((i) => ({ ...i })); }
  invoice(id: string) { const i = this.store.invoices.find(id); return i ? { ...i } : undefined; }
  webhookEvent(eventId: string) { const e = this.store.webhookEvents.find(eventId); return e ? { ...e } : undefined; }
  webhookEvents() { return this.store.webhookEvents.list().map((e) => ({ ...e })); }
  auditLog(subId: string) { return this.store.audit.forSubscription(subId).map((e) => ({ ...e })); }
}
