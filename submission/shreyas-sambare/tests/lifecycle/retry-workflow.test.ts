import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/database';
import { SubscriptionService } from '../../src/services/subscription-service';
import { MockPaymentProvider } from '../../src/providers/mock-payment-provider';

describe('Payment Retry Workflow', () => {
  let provider: MockPaymentProvider;
  let service: SubscriptionService;

  beforeEach(() => {
    db.prepare('DELETE FROM audit_events').run();
    db.prepare('DELETE FROM payments').run();
    db.prepare('DELETE FROM invoices').run();
    db.prepare('DELETE FROM webhook_events').run();
    db.prepare('DELETE FROM subscriptions').run();

    provider = new MockPaymentProvider();
    service = new SubscriptionService(provider);
  });

  async function createExpiredTrial(): Promise<string> {
    const result = await service.createSubscription('cus_retry', 'basic');

    db.prepare(`
      UPDATE subscriptions
      SET trial_ends_at = ?
      WHERE id = ?
    `).run(
      new Date(Date.now() - 1000).toISOString(),
      result.subscriptionId
    );

    return result.subscriptionId;
  }

  it('should activate subscription when retry succeeds', async () => {
    const subscriptionId = await createExpiredTrial();

    provider.setOutcome('declined');

    const firstResult = await service.chargeSubscription(subscriptionId);
    expect(firstResult).toBe('past_due');

    provider.setOutcome('success');

    const secondResult = await service.chargeSubscription(subscriptionId);
    expect(secondResult).toBe('active');

    expect(provider.callCount).toBe(2);

    const payments = db.prepare(`
      SELECT status, attempt_number, idempotency_key
      FROM payments
      ORDER BY attempt_number
    `).all() as {
      status: string;
      attempt_number: number;
      idempotency_key: string;
    }[];

    expect(payments).toHaveLength(2);
    expect(payments[0]?.status).toBe('failed');
    expect(payments[1]?.status).toBe('succeeded');
    expect(payments[0]?.attempt_number).toBe(1);
    expect(payments[1]?.attempt_number).toBe(2);
    expect(payments[0]?.idempotency_key).not.toBe(
      payments[1]?.idempotency_key
    );
  });

  it('should cancel subscription after three failed attempts', async () => {
    const subscriptionId = await createExpiredTrial();

    provider.setOutcome('declined');

    await service.chargeSubscription(subscriptionId);
    await service.chargeSubscription(subscriptionId);
    await service.chargeSubscription(subscriptionId);

    await expect(
  service.chargeSubscription(subscriptionId)
).rejects.toThrow('Cannot charge canceled subscription');

    expect(provider.callCount).toBe(3);

    const payments = db.prepare(`
      SELECT status FROM payments
    `).all() as { status: string }[];

    expect(payments).toHaveLength(3);
    expect(payments.every(payment => payment.status === 'failed')).toBe(true);

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(subscriptionId) as { status: string } | undefined;

    expect(subscription?.status).toBe('canceled');
  });

  it('should not create another charge while an attempt is pending reconciliation', async () => {
    const subscriptionId = await createExpiredTrial();

    provider.setOutcome('timeout');

    await expect(
      service.chargeSubscription(subscriptionId)
    ).rejects.toThrow('Payment provider timeout');

    await expect(
      service.chargeSubscription(subscriptionId)
    ).rejects.toThrow('Payment attempt is pending reconciliation');

    expect(provider.callCount).toBe(1);

    const payments = db.prepare(`
      SELECT status, attempt_number FROM payments
    `).all() as {
      status: string;
      attempt_number: number;
    }[];

    expect(payments).toHaveLength(1);
    expect(payments[0]?.status).toBe('pending');
    expect(payments[0]?.attempt_number).toBe(1);
  });

  it('should reject another charge after subscription becomes active', async () => {
    const subscriptionId = await createExpiredTrial();

    await service.chargeSubscription(subscriptionId);

    await expect(
      service.chargeSubscription(subscriptionId)
    ).rejects.toThrow('Subscription is already active');

    expect(provider.callCount).toBe(1);
  });

  it('should use a stable idempotency key for the same payment attempt', async () => {
    const subscriptionId = await createExpiredTrial();

    provider.setOutcome('timeout');

    await expect(
      service.chargeSubscription(subscriptionId)
    ).rejects.toThrow('Payment provider timeout');

    const payment = db.prepare(`
      SELECT idempotency_key FROM payments
      WHERE invoice_id = (
        SELECT id FROM invoices WHERE subscription_id = ?
      )
    `).get(subscriptionId) as { idempotency_key: string } | undefined;

    expect(payment?.idempotency_key).toContain(':attempt:1');
    expect(provider.calls[0]?.idempotencyKey).toBe(
      payment?.idempotency_key
    );
  });
});