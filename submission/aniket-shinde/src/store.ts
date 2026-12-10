import { Subscription } from './subscription';

export type InvoiceStatus = 'pending' | 'paid' | 'failed' | 'refund_due' | 'refunded';

export interface Invoice {
  id: string;
  subscriptionId: string;
  amount: number;
  currency: string;
  status: InvoiceStatus;
  providerRef?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEventRecord {
  eventId: string;
  type: string;
  subscriptionId: string;
  invoiceId: string;
  outcome: 'applied' | 'ignored';
  deliveries: number;
  receivedAt: string;
}

export interface AuditEntry {
  subscriptionId: string;
  kind: 'created' | 'transition' | 'note';
  trigger?: string;
  from?: string;
  to?: string;
  ref?: string;
  at: string;
}

export class CustomerRepository {
  private ids = new Set<string>();
  add(id: string) { this.ids.add(id); }
  exists(id: string) { return this.ids.has(id); }
}

export class SubscriptionRepository {
  private rows = new Map<string, Subscription>();
  private seq = 0;
  nextId() { return `sub_${++this.seq}`; }
  save(s: Subscription) { this.rows.set(s.id, s); }
  find(id: string) { return this.rows.get(id); }
  list() { return [...this.rows.values()]; }
  removeExcept(keep: Set<string>) { for (const k of [...this.rows.keys()]) if (!keep.has(k)) this.rows.delete(k); }
}

export class InvoiceRepository {
  private rows = new Map<string, Invoice>();
  private seq = 0;
  nextId() { return `inv_${++this.seq}`; }
  insert(inv: Invoice) {
    if (this.rows.has(inv.id)) throw new Error(`duplicate invoice id ${inv.id}`);
    this.rows.set(inv.id, inv);
  }
  find(id: string) { return this.rows.get(id); }
  forSubscription(subscriptionId: string) { return this.list().filter((i) => i.subscriptionId === subscriptionId); }
  list() { return [...this.rows.values()]; }
  removeExcept(keep: Set<string>) { for (const k of [...this.rows.keys()]) if (!keep.has(k)) this.rows.delete(k); }
}

export class WebhookEventRepository {
  private rows = new Map<string, WebhookEventRecord>();
  find(eventId: string) { return this.rows.get(eventId); }
  insert(rec: WebhookEventRecord) { this.rows.set(rec.eventId, rec); }
  list() { return [...this.rows.values()]; }
  removeExcept(keep: Set<string>) { for (const k of [...this.rows.keys()]) if (!keep.has(k)) this.rows.delete(k); }
}

export class AuditLogRepository {
  private rows: AuditEntry[] = [];
  add(e: AuditEntry) { this.rows.push(e); }
  forSubscription(id: string) { return this.rows.filter((r) => r.subscriptionId === id); }
  length() { return this.rows.length; }
  truncate(n: number) { this.rows.length = n; }
}

export class IdempotencyRepository {
  private rows = new Map<string, { fingerprint: string; result: Promise<any> }>();
  find(key: string) { return this.rows.get(key); }
  insert(key: string, v: { fingerprint: string; result: Promise<any> }) { this.rows.set(key, v); }
  remove(key: string) { this.rows.delete(key); }
}

function restoreObject<T extends object>(target: T, copy: T) {
  for (const k of Object.keys(target)) if (!(k in copy)) delete (target as any)[k];
  Object.assign(target, copy);
}

/** In-memory persistence. One instance per test = hard isolation, no stale data. */
export class Store {
  customers = new CustomerRepository();
  subscriptions = new SubscriptionRepository();
  invoices = new InvoiceRepository();
  webhookEvents = new WebhookEventRepository();
  audit = new AuditLogRepository();
  idempotency = new IdempotencyRepository();

  /**
   * Unit of work: all-or-nothing. If fn throws, every row touched (or created) inside it is restored,
   * so a crash half-way through a business operation can never leave a half-applied state behind.
   * Must wrap synchronous work only (no awaits inside), which also makes it atomic w.r.t. other requests.
   */
  transaction<T>(fn: () => T): T {
    const subs = this.subscriptions.list().map((s) => [s, s.snapshot()] as const);
    const subIds = new Set(subs.map(([s]) => s.id));
    const invs = this.invoices.list().map((i) => [i, { ...i }] as const);
    const invIds = new Set(invs.map(([i]) => i.id));
    const evs = this.webhookEvents.list().map((e) => [e, { ...e }] as const);
    const evIds = new Set(evs.map(([e]) => e.eventId));
    const auditLen = this.audit.length();
    try {
      return fn();
    } catch (err) {
      subs.forEach(([s, snap]) => s.restore(snap));
      this.subscriptions.removeExcept(subIds);
      invs.forEach(([i, copy]) => restoreObject(i, copy));
      this.invoices.removeExcept(invIds);
      evs.forEach(([e, copy]) => restoreObject(e, copy));
      this.webhookEvents.removeExcept(evIds);
      this.audit.truncate(auditLen);
      throw err;
    }
  }
}
