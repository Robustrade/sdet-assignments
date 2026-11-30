import { expect } from 'vitest';
import type { PlanCatalog } from '../../src/domain/plans.js';
import type { AuditEvent, ChargeRequest, Invoice, SubscriptionResponse, WebhookOutcome } from '../../src/domain/types.js';
import type { RecordingNotifier } from '../../src/notifications/recording-notifier.js';
import type { FakePaymentProvider } from '../../src/payments/fake-payment-provider.js';
import {
  AuditLogRepository,
  InvoiceRepository,
  MemoryDatabase,
  SubscriptionRepository,
  WebhookEventRepository,
} from '../../src/persistence/repositories.js';
import type { ApiResult } from './api-client.js';

export class BillingAssertions {
  private readonly subscriptions: SubscriptionRepository;
  private readonly invoices: InvoiceRepository;
  private readonly webhooks: WebhookEventRepository;
  private readonly audit: AuditLogRepository;

  constructor(
    database: MemoryDatabase,
    private readonly provider: FakePaymentProvider,
    private readonly notifier: RecordingNotifier,
    private readonly plans: PlanCatalog,
  ) {
    this.subscriptions = new SubscriptionRepository(database);
    this.invoices = new InvoiceRepository(database);
    this.webhooks = new WebhookEventRepository(database);
    this.audit = new AuditLogRepository(database);
  }

  expectSubscription(result: ApiResult, statusCode: number): SubscriptionResponse {
    expect(result.status).toBe(statusCode);
    const body = result.body as SubscriptionResponse;
    expect(body.id).toMatch(/^sub_/);
    expect(body.status).toBeTruthy();
    return body;
  }

  expectError(result: ApiResult, statusCode: number, code: string): void {
    expect(result.status).toBe(statusCode);
    expect(result.body).toMatchObject({ error: code });
  }

  expectApiMatchesDatabase(body: SubscriptionResponse): void {
    const stored = this.subscriptions.findById(body.id);
    expect(stored).toMatchObject({
      id: body.id,
      customerId: body.customer_id,
      planId: body.plan,
      paymentMethodId: body.payment_method_id,
      status: body.status,
      failureCount: body.failure_count,
    });
    expect(Date.parse(stored!.updatedAt)).toBeGreaterThanOrEqual(Date.parse(stored!.createdAt));
  }

  expectStoredStatus(id: string, status: SubscriptionResponse['status'], failureCount?: number): void {
    const stored = this.subscriptions.findById(id);
    expect(stored?.status).toBe(status);
    if (failureCount !== undefined) {
      expect(stored?.failureCount).toBe(failureCount);
    }
  }

  expectSubscriptionCount(count: number): void {
    expect(this.subscriptions.all()).toHaveLength(count);
  }

  expectInvoices(subscriptionId: string, statuses: Array<'succeeded' | 'failed'>): void {
    const invoices = this.invoices.listBySubscription(subscriptionId);
    expect(invoices.map((invoice) => invoice.status)).toEqual(statuses);
  }

  expectInvoiceAmount(subscriptionId: string, amountCents: number): void {
    const invoices = this.invoices.listBySubscription(subscriptionId);
    expect(invoices.length).toBeGreaterThan(0);
    for (const invoice of invoices) {
      expect(invoice.amountCents).toBe(amountCents);
      expect(invoice.currency).toBe('USD');
    }
  }

  expectInvoiceRecords(subscriptionId: string, expected: Array<Partial<Invoice>>): void {
    const invoices = this.invoices.listBySubscription(subscriptionId);
    expect(invoices).toHaveLength(expected.length);
    expect(invoices).toMatchObject(expected);
    for (const invoice of invoices) {
      expect(Date.parse(invoice.createdAt)).not.toBeNaN();
    }
  }

  expectRefunded(invoiceId: string, refunded: boolean): void {
    expect(this.invoices.findById(invoiceId)?.refunded).toBe(refunded);
  }

  expectNoSucceededInvoice(subscriptionId: string): void {
    const succeeded = this.invoices.listBySubscription(subscriptionId).filter((invoice) => invoice.status === 'succeeded');
    expect(succeeded).toHaveLength(0);
  }

  expectWebhook(eventId: string, deliveryCount: number, outcome?: WebhookOutcome): void {
    const record = this.webhooks.findByEventId(eventId);
    expect(record).toBeDefined();
    expect(record?.deliveryCount).toBe(deliveryCount);
    if (outcome) {
      expect(record?.outcome).toBe(outcome);
    }
  }

  expectWebhookCount(count: number): void {
    expect(this.webhooks.all()).toHaveLength(count);
  }

  expectAuditKind(subscriptionId: string, kind: string): void {
    expect(this.audit.listBySubscription(subscriptionId).some((event) => event.kind === kind)).toBe(true);
  }

  expectAuditTrail(subscriptionId: string, expected: Array<Partial<AuditEvent>>): void {
    const events = this.audit.listBySubscription(subscriptionId);
    expect(events).toHaveLength(expected.length);
    expect(events).toMatchObject(expected);
    const timestamps = events.map((event) => Date.parse(event.at));
    expect(timestamps.every(Number.isFinite)).toBe(true);
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  }

  expectAuditCount(count: number): void {
    expect(this.audit.all()).toHaveLength(count);
  }

  expectProviderCalls(count: number): void {
    expect(this.provider.calls).toHaveLength(count);
  }

  expectCharge(index: number, expected: Partial<ChargeRequest>): void {
    expect(this.provider.calls[index]).toMatchObject(expected);
  }

  expectNotificationCount(count: number): void {
    expect(this.notifier.sent).toHaveLength(count);
  }

  expectNoContradictoryRecords(): void {
    for (const subscription of this.subscriptions.all()) {
      const invoices = this.invoices.listBySubscription(subscription.id);
      if (subscription.status === 'active') {
        expect(invoices.some((invoice) => invoice.status === 'succeeded')).toBe(true);
      }
      const plan = this.plans.get(subscription.planId);
      expect(plan).toBeDefined();
      for (const invoice of invoices) {
        expect(invoice.amountCents).toBe(plan!.priceCents);
        expect(invoice.currency).toBe(plan!.currency);
      }
    }
  }
}
