import type { Subscription } from "../domain/Subscription";

export type InvoiceStatus =
  | "pending"
  | "paid"
  | "failed"
  | "refunded";

export interface Invoice {
  id: string;
  subscriptionId: string;
  customerId: string;
  amount: number;
  currency: string;
  status: InvoiceStatus;
  providerReference?: string;
  idempotencyKey: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookEvent {
  eventId: string;
  type: string;
  subscriptionId: string;
  invoiceId?: string;
  receivedAt: Date;
  processedAt?: Date;
  providerCreatedAt?: Date;
  processingResult:
    | "processed"
    | "ignored"
    | "duplicate";
}

export interface AuditEntry {
  id: string;
  subscriptionId: string;
  action: string;
  fromStatus?: string;
  toStatus?: string;
  reason: string;
  createdAt: Date;
}

export class InMemoryBillingRepository {
  private subscriptions = new Map<string, Subscription>();

  private invoices = new Map<string, Invoice>();

  private webhookEvents = new Map<string, WebhookEvent>();

  private auditEntries: AuditEntry[] = [];

  private invoiceCounter = 0;

  private auditCounter = 0;

  // -----------------------------
  // Subscription operations
  // -----------------------------

  createSubscription(
    subscription: Subscription,
  ): Subscription {
    if (this.subscriptions.has(subscription.id)) {
      throw new Error(
        `Subscription already exists: ${subscription.id}`,
      );
    }

    const stored = this.cloneSubscription(subscription);

    this.subscriptions.set(stored.id, stored);

    return this.cloneSubscription(stored);
  }

  getSubscription(
    subscriptionId: string,
  ): Subscription | undefined {
    const subscription =
      this.subscriptions.get(subscriptionId);

    return subscription
      ? this.cloneSubscription(subscription)
      : undefined;
  }

  updateSubscription(
    subscription: Subscription,
  ): Subscription {
    if (!this.subscriptions.has(subscription.id)) {
      throw new Error(
        `Subscription not found: ${subscription.id}`,
      );
    }

    const stored = this.cloneSubscription(subscription);

    this.subscriptions.set(stored.id, stored);

    return this.cloneSubscription(stored);
  }

  listSubscriptions(): Subscription[] {
    return Array.from(this.subscriptions.values()).map(
      (subscription) =>
        this.cloneSubscription(subscription),
    );
  }

  // -----------------------------
  // Invoice operations
  // -----------------------------

  createInvoice(
    invoice: Omit<Invoice, "id">,
  ): Invoice {
    this.invoiceCounter += 1;

    const stored: Invoice = {
      ...invoice,
      id: `inv_${this.invoiceCounter}`,
      createdAt: new Date(invoice.createdAt),
      updatedAt: new Date(invoice.updatedAt),
    };

    this.invoices.set(stored.id, stored);

    return this.cloneInvoice(stored);
  }

  getInvoice(
    invoiceId: string,
  ): Invoice | undefined {
    const invoice = this.invoices.get(invoiceId);

    return invoice
      ? this.cloneInvoice(invoice)
      : undefined;
  }

  updateInvoice(invoice: Invoice): Invoice {
    if (!this.invoices.has(invoice.id)) {
      throw new Error(
        `Invoice not found: ${invoice.id}`,
      );
    }

    const stored = this.cloneInvoice(invoice);

    this.invoices.set(stored.id, stored);

    return this.cloneInvoice(stored);
  }

  listInvoices(
    subscriptionId?: string,
  ): Invoice[] {
    return Array.from(this.invoices.values())
      .filter(
        (invoice) =>
          !subscriptionId ||
          invoice.subscriptionId === subscriptionId,
      )
      .map((invoice) => this.cloneInvoice(invoice));
  }

  // -----------------------------
  // Webhook event operations
  // -----------------------------

  recordWebhookEvent(
    event: WebhookEvent,
  ): boolean {
    if (this.webhookEvents.has(event.eventId)) {
      return false;
    }

    this.webhookEvents.set(
      event.eventId,
      this.cloneWebhookEvent(event),
    );

    return true;
  }

  getWebhookEvent(
    eventId: string,
  ): WebhookEvent | undefined {
    const event = this.webhookEvents.get(eventId);

    return event
      ? this.cloneWebhookEvent(event)
      : undefined;
  }

  listWebhookEvents(): WebhookEvent[] {
    return Array.from(this.webhookEvents.values()).map(
      (event) => this.cloneWebhookEvent(event),
    );
  }

  // -----------------------------
  // Audit operations
  // -----------------------------

  addAuditEntry(
    entry: Omit<AuditEntry, "id">,
  ): AuditEntry {
    this.auditCounter += 1;

    const stored: AuditEntry = {
      ...entry,
      id: `audit_${this.auditCounter}`,
      createdAt: new Date(entry.createdAt),
    };

    this.auditEntries.push(stored);

    return this.cloneAuditEntry(stored);
  }

  listAuditEntries(
    subscriptionId: string,
  ): AuditEntry[] {
    return this.auditEntries
      .filter(
        (entry) =>
          entry.subscriptionId === subscriptionId,
      )
      .map((entry) => this.cloneAuditEntry(entry));
  }

  // -----------------------------
  // Test isolation
  // -----------------------------

  clear(): void {
    this.subscriptions.clear();
    this.invoices.clear();
    this.webhookEvents.clear();
    this.auditEntries = [];

    this.invoiceCounter = 0;
    this.auditCounter = 0;
  }

  // -----------------------------
  // Defensive copying
  // -----------------------------

  private cloneSubscription(
    subscription: Subscription,
  ): Subscription {
    return {
      ...subscription,
      createdAt: new Date(subscription.createdAt),
      updatedAt: new Date(subscription.updatedAt),
      canceledAt: subscription.canceledAt
        ? new Date(subscription.canceledAt)
        : undefined,
    };
  }

  private cloneInvoice(invoice: Invoice): Invoice {
    return {
      ...invoice,
      createdAt: new Date(invoice.createdAt),
      updatedAt: new Date(invoice.updatedAt),
    };
  }

  private cloneWebhookEvent(
    event: WebhookEvent,
  ): WebhookEvent {
    return {
      ...event,
      receivedAt: new Date(event.receivedAt),
      processedAt: event.processedAt
        ? new Date(event.processedAt)
        : undefined,
      providerCreatedAt: event.providerCreatedAt
        ? new Date(event.providerCreatedAt)
        : undefined,
    };
  }

  private cloneAuditEntry(
    entry: AuditEntry,
  ): AuditEntry {
    return {
      ...entry,
      createdAt: new Date(entry.createdAt),
    };
  }
}