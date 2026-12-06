import { AuditEntry, Customer, Invoice, Plan, Subscription, WebhookEvent } from '../domain/types';
// Lightweight in-memory persistence adapter for this assignment; replace with a database in production.
export class InMemoryRepository {
    readonly customers = new Map<string, Customer>();
    readonly plans = new Map<string, Plan>();
    readonly subscriptions = new Map<string, Subscription>();
    readonly invoices = new Map<string, Invoice>();
    readonly webhookEvents = new Map<string, {
        event: WebhookEvent;
        processed: boolean;
    }>();
    readonly audit: AuditEntry[] = [];
    clear(): void { this.customers.clear(); this.plans.clear(); this.subscriptions.clear(); this.invoices.clear(); this.webhookEvents.clear(); this.audit.length = 0; }
    findInvoices(subscriptionId: string): Invoice[] { return [...this.invoices.values()].filter(x => x.subscriptionId === subscriptionId); }
    findAudit(subscriptionId: string): AuditEntry[] { return this.audit.filter(x => x.subscriptionId === subscriptionId); }
}
