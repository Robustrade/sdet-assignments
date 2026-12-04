import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../../src/database/database';
import { SubscriptionService } from '../../src/services/subscription-service';
import { MockPaymentProvider } from '../../src/providers/mock-payment-provider';

describe('Subscription Service', () => {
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

  it('should create subscription in trialing status without charging', async () => {
    const result = await service.createSubscription('cus_001', 'basic');

    expect(result.status).toBe('trialing');
    expect(provider.callCount).toBe(0);

    const subscription = db.prepare(`
      SELECT status, trial_ends_at
      FROM subscriptions WHERE id = ?
    `).get(result.subscriptionId) as {
      status: string;
      trial_ends_at: string;
    };

    expect(subscription.status).toBe('trialing');
    expect(new Date(subscription.trial_ends_at).getTime()).toBeGreaterThan(Date.now());
  });

  it('should not charge while trial is active', async () => {
    const result = await service.createSubscription('cus_001', 'basic');

    await expect(
      service.chargeSubscription(result.subscriptionId)
    ).rejects.toThrow('Subscription trial is still active');

    expect(provider.callCount).toBe(0);
  });

  it('should activate subscription after successful first payment', async () => {
    const result = await service.createSubscription('cus_001', 'basic');

    db.prepare(`
      UPDATE subscriptions SET trial_ends_at = ?
      WHERE id = ?
    `).run(new Date(Date.now() - 1000).toISOString(), result.subscriptionId);

    const status = await service.chargeSubscription(result.subscriptionId);

    expect(status).toBe('active');
    expect(provider.callCount).toBe(1);

    const subscription = db.prepare(`
      SELECT status FROM subscriptions WHERE id = ?
    `).get(result.subscriptionId) as { status: string };

    expect(subscription.status).toBe('active');
  });

  it('should mark subscription past_due when first payment is declined', async () => {
    provider.setOutcome('declined');

    const result = await service.createSubscription('cus_001', 'basic');

    db.prepare(`
      UPDATE subscriptions SET trial_ends_at = ?
      WHERE id = ?
    `).run(new Date(Date.now() - 1000).toISOString(), result.subscriptionId);

    const status = await service.chargeSubscription(result.subscriptionId);

    expect(status).toBe('past_due');
    expect(provider.callCount).toBe(1);
  });

  it('should reject invalid plan without calling payment provider', async () => {
    await expect(
      service.createSubscription('cus_001', 'invalid')
    ).rejects.toThrow('Invalid plan: invalid');

    expect(provider.callCount).toBe(0);
  });

  it('should reject empty customer ID without calling payment provider', async () => {
    await expect(
      service.createSubscription('', 'basic')
    ).rejects.toThrow('Customer ID is required');

    expect(provider.callCount).toBe(0);
  });

  it('should preserve pending invoice when provider times out', async () => {
    provider.setOutcome('timeout');

    const result = await service.createSubscription('cus_001', 'basic');

    db.prepare(`
      UPDATE subscriptions SET trial_ends_at = ?
      WHERE id = ?
    `).run(new Date(Date.now() - 1000).toISOString(), result.subscriptionId);

    await expect(
      service.chargeSubscription(result.subscriptionId)
    ).rejects.toThrow('Payment provider timeout');

    expect(provider.callCount).toBe(1);

    const invoice = db.prepare(`
      SELECT status FROM invoices WHERE subscription_id = ?
    `).get(result.subscriptionId) as { status: string };

    expect(invoice.status).toBe('pending');
  });
});