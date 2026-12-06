import { describe, expect, it } from 'vitest';
import { SubscriptionStateMachine } from '../src/domain/subscription-state';
import { TestFixture } from '../src/testkit/fixture';
import { SubscriptionRequestBuilder } from '../src/domain/builders';
// Unit tests verify allowed transitions and isolate payment outcomes through the provider adapter.
describe('State machine and payment provider seam', () => {
    it.each([
        ['trialing', 'active'], ['trialing', 'past_due'], ['trialing', 'canceled'], ['active', 'past_due'], ['active', 'canceled'], ['past_due', 'active'], ['past_due', 'canceled']
    ] as const)('allows %s -> %s', (from, to) => expect(new SubscriptionStateMachine().transition(from, to)).toBe(to));
    it.each([['canceled', 'active'], ['canceled', 'past_due'], ['active', 'trialing'], ['past_due', 'trialing']] as const)('blocks %s -> %s', (from, to) => expect(() => new SubscriptionStateMachine().transition(from, to)).toThrow(/Invalid subscription transition/));
    it('uses the provider adapter for immediate billing and records a successful charge', async () => {
        const fx = new TestFixture();
        fx.reset();
        fx.repository.plans.set('pro', { code: 'pro', amount: 4900, currency: 'USD', trialDays: 0, chargeImmediately: true });
        const sub = await fx.service.create(new SubscriptionRequestBuilder().build());
        expect(sub.status).toBe('active');
        expect(fx.paymentProvider.calls).toHaveLength(1);
        expect(fx.paymentProvider.calls[0]).toMatchObject({ customerId: 'cust_001', paymentMethodId: 'pm_test_visa_4242', amount: 4900, currency: 'USD', idempotencyKey: `initial:${sub.id}` });
        expect(fx.repository.findInvoices(sub.id)[0].status).toBe('paid');
    });
    it('handles provider decline and timeout without claiming an active subscription', async () => {
        const declined = new TestFixture();
        declined.reset();
        declined.repository.plans.set('pro', { code: 'pro', amount: 4900, currency: 'USD', trialDays: 0, chargeImmediately: true });
        declined.paymentProvider.setOutcome('decline');
        const declinedSub = await declined.service.create(new SubscriptionRequestBuilder().build());
        expect(declinedSub.status).toBe('past_due');
        expect(declined.repository.findInvoices(declinedSub.id)[0].status).toBe('failed');
        const timeout = new TestFixture();
        timeout.reset();
        timeout.repository.plans.set('pro', { code: 'pro', amount: 4900, currency: 'USD', trialDays: 0, chargeImmediately: true });
        timeout.paymentProvider.setOutcome('timeout');
        const timeoutSub = await timeout.service.create(new SubscriptionRequestBuilder().build());
        expect(timeoutSub.status).toBe('past_due');
        expect(timeout.repository.findInvoices(timeoutSub.id)[0].status).toBe('failed');
    });
});
