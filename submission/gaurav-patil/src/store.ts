import type { PlanId } from './plans.js';
import type { SubscriptionStatus } from './lifecycle.js';

export interface SubscriptionRow {
  id: string;
  customerId: string;
  plan: PlanId;
  paymentMethodId: string;
  status: SubscriptionStatus;
}

export interface InvoiceRow {
  id: string;
  subscriptionId: string;
  amount: number;
  currency: string;
  status: 'paid' | 'failed' | 'pending' | 'refunded';
}

export interface WebhookEventRow {
  eventId: string;
  type: string;
  subscriptionId: string;
  duplicate: boolean;
}

export interface AuditEventRow {
  subscriptionId: string;
  action: string;
  fromStatus: SubscriptionStatus | null;
  toStatus: SubscriptionStatus;
}

export class Store {
  readonly subscriptions = new Map<string, SubscriptionRow>();
  private readonly invoices: InvoiceRow[] = [];
  private readonly webhookEvents: WebhookEventRow[] = [];
  private readonly auditEvents: AuditEventRow[] = [];

  saveSubscription(row: SubscriptionRow): void {
    this.subscriptions.set(row.id, { ...row });
  }

  getSubscription(id: string): SubscriptionRow | undefined {
    const row = this.subscriptions.get(id);
    return row ? { ...row } : undefined;
  }

  addInvoice(row: InvoiceRow): void {
    this.invoices.push({ ...row });
  }

  updateInvoiceStatus(id: string, status: InvoiceRow['status']): boolean {
    const inv = this.invoices.find((row) => row.id === id);
    if (!inv) return false;
    inv.status = status;
    return true;
  }

  invoicesFor(subscriptionId: string): InvoiceRow[] {
    return this.invoices
      .filter((inv) => inv.subscriptionId === subscriptionId)
      .map((inv) => ({ ...inv }));
  }

  hasWebhookEvent(eventId: string): boolean {
    return this.webhookEvents.some((ev) => ev.eventId === eventId);
  }

  addWebhookEvent(row: WebhookEventRow): void {
    this.webhookEvents.push({ ...row });
  }

  webhookEventsById(eventId: string): WebhookEventRow[] {
    return this.webhookEvents
      .filter((ev) => ev.eventId === eventId)
      .map((ev) => ({ ...ev }));
  }

  addAuditEvent(row: AuditEventRow): void {
    this.auditEvents.push({ ...row });
  }

  auditFor(subscriptionId: string): AuditEventRow[] {
    return this.auditEvents
      .filter((ev) => ev.subscriptionId === subscriptionId)
      .map((ev) => ({ ...ev }));
  }
}