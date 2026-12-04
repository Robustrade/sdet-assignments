import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/database';
import { WebhookProcessor } from '../../src/services/webhook-processor';
import type { WebhookEvent } from '../../src/models/webhook';

describe('Webhook Processor', () => {
  const processor = new WebhookProcessor();

  beforeEach(() => {
    db.prepare('DELETE FROM audit_events').run();
    db.prepare('DELETE FROM payments').run();
    db.prepare('DELETE FROM invoices').run();
    db.prepare('DELETE FROM webhook_events').run();
    db.prepare('DELETE FROM subscriptions').run();

    db.prepare(`
      INSERT INTO subscriptions (id, customer_id, plan_id, status)
      VALUES ('sub_001', 'cus_001', 'basic', 'trialing')
    `).run();

    db.prepare(`
      INSERT INTO invoices (id, subscription_id, amount, currency, status)
      VALUES ('inv_001', 'sub_001', 1000, 'INR', 'pending')
    `).run();
  });

  const successEvent: WebhookEvent = {
    event_id: 'evt_success_001',
    type: 'payment.succeeded',
    subscription_id: 'sub_001',
    invoice_id: 'inv_001',
    amount: 1000,
    currency: 'INR'
  };

  it('should activate subscription after successful payment', () => {
    processor.process(successEvent);

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = 'sub_001'
    `).get() as { status: string };

    expect(subscription.status).toBe('active');
  });

  it('should mark invoice as paid after successful payment', () => {
    processor.process(successEvent);

    const invoice = db.prepare(`
      SELECT status FROM invoices WHERE id = 'inv_001'
    `).get() as { status: string };

    expect(invoice.status).toBe('paid');
  });

  it('should persist successful payment', () => {
    processor.process(successEvent);

    const payment = db.prepare(`
      SELECT status FROM payments WHERE invoice_id = 'inv_001'
    `).get() as { status: string };

    expect(payment.status).toBe('succeeded');
  });

  it('should ignore duplicate webhook delivery', () => {
    processor.process(successEvent);

    const duplicateResult = processor.process(successEvent);

    expect(duplicateResult).toBe(false);

    const payments = db.prepare(`
      SELECT COUNT(*) AS count
      FROM payments
      WHERE invoice_id = 'inv_001'
    `).get() as { count: number };

    expect(payments.count).toBe(1);
  });

  it('should move subscription to past_due after failed payment', () => {
    const failedEvent: WebhookEvent = {
      ...successEvent,
      event_id: 'evt_failed_001',
      type: 'payment.failed'
    };

    processor.process(failedEvent);

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = 'sub_001'
    `).get() as { status: string };

    expect(subscription.status).toBe('past_due');
  });

  it('should not regress subscription after an out-of-order failure event', () => {
    processor.process(successEvent);

    const lateFailure: WebhookEvent = {
      ...successEvent,
      event_id: 'evt_late_failure_001',
      type: 'payment.failed'
    };

    processor.process(lateFailure);

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = 'sub_001'
    `).get() as { status: string };

    expect(subscription.status).toBe('active');

    const payments = db.prepare(`
      SELECT COUNT(*) AS count
      FROM payments
      WHERE invoice_id = 'inv_001'
    `).get() as { count: number };

    expect(payments.count).toBe(1);
  });
  it('should roll back webhook event when processing fails', () => {
  const invalidEvent: WebhookEvent = {
    ...successEvent,
    event_id: 'evt_invalid_001',
    invoice_id: 'inv_missing'
  };

  expect(() => processor.process(invalidEvent))
    .toThrow('Subscription or invoice not found');

  const eventCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM webhook_events
    WHERE event_id = 'evt_invalid_001'
  `).get() as { count: number };

  expect(eventCount.count).toBe(0);
});
it('should not reactivate a canceled subscription after a late success webhook', () => {
  db.prepare(`
    UPDATE subscriptions
    SET status = 'canceled'
    WHERE id = 'sub_001'
  `).run();

  processor.process(successEvent);

  const subscription = db.prepare(`
    SELECT status FROM subscriptions WHERE id = 'sub_001'
  `).get() as { status: string };

  expect(subscription.status).toBe('canceled');

  const paymentCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM payments
    WHERE invoice_id = 'inv_001'
  `).get() as { count: number };

  expect(paymentCount.count).toBe(0);
});
it('should reject webhook with incorrect payment amount', () => {
  const invalidEvent: WebhookEvent = {
    ...successEvent,
    event_id: 'evt_wrong_amount',
    amount: 500
  };

  expect(() => processor.process(invalidEvent))
    .toThrow('Webhook amount or currency mismatch');

  const invoice = db.prepare(`
    SELECT status FROM invoices WHERE id = 'inv_001'
  `).get() as { status: string };

  expect(invoice.status).toBe('pending');

  const eventCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM webhook_events
    WHERE event_id = 'evt_wrong_amount'
  `).get() as { count: number };

  expect(eventCount.count).toBe(0);
});
it('should mark payment and invoice as refunded', () => {
  // First, successfully process the payment.
  processor.process(successEvent);

  const refundEvent: WebhookEvent = {
    ...successEvent,
    event_id: 'evt_refund_001',
    type: 'payment.refunded'
  };

  processor.process(refundEvent);

  const payment = db.prepare(`
    SELECT status FROM payments WHERE invoice_id = 'inv_001'
  `).get() as { status: string };

  const invoice = db.prepare(`
    SELECT status FROM invoices WHERE id = 'inv_001'
  `).get() as { status: string };

  const subscription = db.prepare(`
    SELECT status FROM subscriptions WHERE id = 'sub_001'
  `).get() as { status: string };

  expect(payment.status).toBe('refunded');
  expect(invoice.status).toBe('refunded');
  expect(subscription.status).toBe('active');
});

it('should reject refund when no successful payment exists', () => {
  const refundEvent: WebhookEvent = {
    ...successEvent,
    event_id: 'evt_refund_invalid',
    type: 'payment.refunded'
  };

  expect(() => processor.process(refundEvent))
    .toThrow('No successful payment found to refund');

  const eventCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM webhook_events
    WHERE event_id = 'evt_refund_invalid'
  `).get() as { count: number };

  expect(eventCount.count).toBe(0);
});
it('should not overwrite refunded invoice after late payment webhooks', () => {
  // First, successfully process payment.
  processor.process(successEvent);

  // Then process refund.
  processor.process({
    ...successEvent,
    event_id: 'evt_refund_order_001',
    type: 'payment.refunded'
  });

  // A late success event arrives with a different event ID.
  processor.process({
    ...successEvent,
    event_id: 'evt_late_success_001'
  });

  // A late failure event also arrives.
  processor.process({
    ...successEvent,
    event_id: 'evt_late_failure_001',
    type: 'payment.failed'
  });

  const invoice = db.prepare(`
    SELECT status FROM invoices WHERE id = 'inv_001'
  `).get() as { status: string };

  const payment = db.prepare(`
    SELECT status FROM payments WHERE invoice_id = 'inv_001'
  `).get() as { status: string };

  expect(invoice.status).toBe('refunded');
  expect(payment.status).toBe('refunded');
});
it('should not reactivate a canceled subscription after a delayed success webhook', () => {
  const subscriptionId = 'sub_canceled_webhook';
  const invoiceId = 'inv_canceled_webhook';

  db.prepare(`
    INSERT INTO subscriptions (
      id, customer_id, plan_id, status
    )
    VALUES (?, ?, ?, ?)
  `).run(subscriptionId, 'cus_webhook', 'basic', 'canceled');

  db.prepare(`
    INSERT INTO invoices (
      id, subscription_id, amount, currency, status
    )
    VALUES (?, ?, ?, ?, ?)
  `).run(invoiceId, subscriptionId, 1000, 'INR', 'pending');

  const event = {
    event_id: 'evt_delayed_success_after_cancel',
    type: 'payment.succeeded' as const,
    subscription_id: subscriptionId,
    invoice_id: invoiceId,
    amount: 1000,
    currency: 'INR'
  };

  const result = processor.process(event);

  expect(result).toBe(true);

  const subscription = db.prepare(`
    SELECT status FROM subscriptions WHERE id = ?
  `).get(subscriptionId) as { status: string } | undefined;

  expect(subscription?.status).toBe('canceled');
});
});