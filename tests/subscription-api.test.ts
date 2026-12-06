import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestFixture } from '../src/testkit/fixture';
import { SubscriptionRequestBuilder } from '../src/domain/builders';
// API-level tests cover creation, retrieval, cancellation, validation and persisted state.
describe('Subscription API and persistence', () => {
    const fx = new TestFixture();
    beforeEach(() => fx.reset());
    it('creates a trial subscription and persists the same state returned by the API', async () => {
        const response = await request(fx.app).post('/subscriptions').send(new SubscriptionRequestBuilder().build());
        expect(response.status).toBe(201);
        expect(response.body.status).toBe('trialing');
        expect(fx.repository.subscriptions.get(response.body.id)?.status).toBe(response.body.status);
        expect(fx.paymentProvider.calls).toHaveLength(0);
    });
    it('returns the subscription on retrieval and cancels it with an audit record', async () => {
        const created = await request(fx.app).post('/subscriptions').send(new SubscriptionRequestBuilder().build());
        const fetched = await request(fx.app).get(`/subscriptions/${created.body.id}`);
        expect(fetched.status).toBe(200);
        expect(fetched.body.id).toBe(created.body.id);
        const canceled = await request(fx.app).post(`/subscriptions/${created.body.id}/cancel`);
        expect(canceled.body.status).toBe('canceled');
        expect(fx.repository.findAudit(created.body.id)).toMatchObject([{ from: 'trialing', to: 'canceled' }]);
    });
    it.each([
        [{ customer_id: 'missing', plan: 'pro', payment_method_id: 'pm_ok' }, 'Unknown or missing customer'],
        [{ customer_id: 'cust_001', plan: 'enterprise', payment_method_id: 'pm_ok' }, 'Unknown plan'],
        [{ customer_id: 'cust_001', plan: 'pro', payment_method_id: '' }, 'Invalid or missing payment method']
    ])('rejects invalid creation without persistence or provider calls', async (payload, message) => {
        const response = await request(fx.app).post('/subscriptions').send(payload);
        expect(response.status).toBe(400);
        expect(response.body.error).toBe(message);
        expect(fx.repository.subscriptions.size).toBe(0);
        expect(fx.paymentProvider.calls).toHaveLength(0);
    });
    it('rejects a second cancellation and does not change the audit history', async () => {
        const created = await request(fx.app).post('/subscriptions').send(new SubscriptionRequestBuilder().build());
        await request(fx.app).post(`/subscriptions/${created.body.id}/cancel`);
        const count = fx.repository.audit.length;
        const second = await request(fx.app).post(`/subscriptions/${created.body.id}/cancel`);
        expect(second.status).toBe(409);
        expect(fx.repository.audit).toHaveLength(count);
    });
});
