import type {
  AuditEvent,
  Customer,
  Invoice,
  Subscription,
  WebhookEventRecord,
} from '../domain/types.js';

export class MemoryDatabase {
  readonly customers = new Map<string, Customer>();
  readonly subscriptions = new Map<string, Subscription>();
  readonly invoices = new Map<string, Invoice>();
  readonly webhookEvents = new Map<string, WebhookEventRecord>();
  audit: AuditEvent[] = [];
}

export class CustomerRepository {
  constructor(private readonly database: MemoryDatabase) {}

  insert(customer: Customer): void {
    this.database.customers.set(customer.id, customer);
  }

  findById(id: string): Customer | undefined {
    return this.database.customers.get(id);
  }
}

export class SubscriptionRepository {
  constructor(private readonly database: MemoryDatabase) {}

  insert(subscription: Subscription): void {
    this.database.subscriptions.set(subscription.id, subscription);
  }

  update(subscription: Subscription): void {
    this.database.subscriptions.set(subscription.id, subscription);
  }

  delete(id: string): void {
    this.database.subscriptions.delete(id);
  }

  findById(id: string): Subscription | undefined {
    const found = this.database.subscriptions.get(id);
    return found ? { ...found } : undefined;
  }

  all(): Subscription[] {
    return [...this.database.subscriptions.values()].map((subscription) => ({ ...subscription }));
  }
}

export class InvoiceRepository {
  constructor(private readonly database: MemoryDatabase) {}

  insert(invoice: Invoice): void {
    this.database.invoices.set(invoice.id, invoice);
  }

  update(invoice: Invoice): void {
    this.database.invoices.set(invoice.id, invoice);
  }

  findById(id: string): Invoice | undefined {
    const found = this.database.invoices.get(id);
    return found ? { ...found } : undefined;
  }

  listBySubscription(subscriptionId: string): Invoice[] {
    return [...this.database.invoices.values()]
      .filter((invoice) => invoice.subscriptionId === subscriptionId)
      .map((invoice) => ({ ...invoice }));
  }
}

export class WebhookEventRepository {
  constructor(private readonly database: MemoryDatabase) {}

  insert(record: WebhookEventRecord): void {
    this.database.webhookEvents.set(record.eventId, record);
  }

  findByEventId(eventId: string): WebhookEventRecord | undefined {
    const found = this.database.webhookEvents.get(eventId);
    return found ? { ...found } : undefined;
  }

  markRedelivered(eventId: string): WebhookEventRecord {
    const existing = this.database.webhookEvents.get(eventId);
    if (!existing) {
      throw new Error(`Unknown webhook event: ${eventId}`);
    }
    const updated: WebhookEventRecord = { ...existing, deliveryCount: existing.deliveryCount + 1 };
    this.database.webhookEvents.set(eventId, updated);
    return { ...updated };
  }

  all(): WebhookEventRecord[] {
    return [...this.database.webhookEvents.values()].map((record) => ({ ...record }));
  }
}

export class AuditLogRepository {
  constructor(private readonly database: MemoryDatabase) {}

  append(event: AuditEvent): void {
    this.database.audit.push(event);
  }

  listBySubscription(subscriptionId: string): AuditEvent[] {
    return this.database.audit
      .filter((event) => event.subscriptionId === subscriptionId)
      .map((event) => ({ ...event }));
  }

  all(): AuditEvent[] {
    return this.database.audit.map((event) => ({ ...event }));
  }

  deleteBySubscription(subscriptionId: string): void {
    this.database.audit = this.database.audit.filter((event) => event.subscriptionId !== subscriptionId);
  }
}
