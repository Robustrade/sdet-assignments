import { AuditEntry, Invoice, Subscription, WebhookEvent } from "./domain.js";

export class Repositories {
  subscriptions = new Map<string, Subscription>();
  invoices = new Map<string, Invoice>();
  webhookEvents = new Map<string, WebhookEvent>();
  audit = new Map<string, AuditEntry>();

  reset(): void {
    this.subscriptions.clear();
    this.invoices.clear();
    this.webhookEvents.clear();
    this.audit.clear();
  }

  findSubscription(id: string): Subscription | undefined {
    return this.subscriptions.get(id);
  }

  findInvoice(id: string): Invoice | undefined {
    return this.invoices.get(id);
  }

  invoicesFor(subscriptionId: string): Invoice[] {
    return [...this.invoices.values()].filter((invoice) => invoice.subscriptionId === subscriptionId);
  }

  auditFor(subscriptionId: string): AuditEntry[] {
    return [...this.audit.values()].filter((entry) => entry.subscriptionId === subscriptionId);
  }
}
