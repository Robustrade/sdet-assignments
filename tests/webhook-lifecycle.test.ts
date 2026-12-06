import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { TestFixture } from '../src/testkit/fixture';
import { SubscriptionRequestBuilder, WebhookBuilder } from '../src/domain/builders';
// End-to-end webhook tests cover signature checks, lifecycle transitions and duplicate delivery.
describe('Webhook lifecycle, idempotency and persistence', () => {
    const fx = new TestFixture();
    beforeEach(() => fx.reset());
    async function create(): Promise<string> {
        const response = await request(fx.app).post('/subscriptions').send(new SubscriptionRequestBuilder().build());
        return response.body.id;
    }
    async function send(event: ReturnType<WebhookBuilder['build']>, signatureOverride?: string) {
        const raw = JSON.stringify(event);
        const signature = signatureOverride ?? fx.signature.sign(raw);
        return request(fx.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json').set('X-Provider-Signature', signature).send(event);
    }
    it('moves trialing to active after a successful payment and persists invoice, event and audit', async () => {
        const id = await create();
        const event = new WebhookBuilder().forSubscription(id).forInvoice('inv_first').build();
        const response = await send(event);
        expect(response.status).toBe(200);
        expect(response.body.subscription.status).toBe('active');
        expect(fx.repository.invoices.get('inv_first')?.status).toBe('paid');
        expect(fx.repository.webhookEvents.has(event.eventId)).toBe(true);
        expect(fx.repository.findAudit(id)).toMatchObject([{ from: 'trialing', to: 'active' }]);
    });
    it('moves trialing to past_due on payment failure and records failed invoice', async () => {
        const id = await create();
        const event = new WebhookBuilder().withType('payment.failed').forSubscription(id).forInvoice('inv_fail').build();
        const response = await send(event);
        expect(response.body.subscription.status).toBe('past_due');
        expect(fx.repository.invoices.get('inv_fail')?.status).toBe('failed');
    });
    it('processes a repeated event exactly once without duplicate invoice or audit side effects', async () => {
        const id = await create();
        const event = new WebhookBuilder().forSubscription(id).forInvoice('inv_once').build();
        await send(event);
        const auditCount = fx.repository.audit.length;
        const duplicate = await send(event);
        expect(duplicate.body.duplicate).toBe(true);
        expect(fx.repository.invoices.size).toBe(1);
        expect(fx.repository.audit).toHaveLength(auditCount);
        expect(fx.repository.webhookEvents.size).toBe(1);
    });
    it('does not reactivate a canceled subscription after a success webhook', async () => {
        const id = await create();
        await request(fx.app).post(`/subscriptions/${id}/cancel`);
        const event = new WebhookBuilder().forSubscription(id).build();
        const response = await send(event);
        expect(response.body.subscription.status).toBe('canceled');
        expect(fx.repository.invoices.size).toBe(0);
    });
    it('does not let a late failed event regress an already paid invoice', async () => {
        const id = await create();
        await send(new WebhookBuilder().withEventId('evt_paid').forSubscription(id).forInvoice('inv_same').build());
        const lateFailure = new WebhookBuilder().withEventId('evt_late_fail').withType('payment.failed').forSubscription(id).forInvoice('inv_same').build();
        const response = await send(lateFailure);
        expect(response.body.subscription.status).toBe('active');
        expect(fx.repository.invoices.get('inv_same')?.status).toBe('paid');
    });
    it('rejects forged signatures and malformed payloads without recording events', async () => {
        const id = await create();
        const valid = new WebhookBuilder().forSubscription(id).build();
        expect((await send(valid, 'bad-signature')).status).toBe(401);
        const malformed = { eventId: 'evt_bad', type: 'payment.succeeded', subscriptionId: id };
        const raw = JSON.stringify(malformed);
        const response = await request(fx.app).post('/webhooks/payment-provider').set('Content-Type', 'application/json').set('X-Provider-Signature', fx.signature.sign(raw)).send(malformed);
        expect(response.status).toBe(400);
        expect(fx.repository.webhookEvents.size).toBe(0);
    });
    it('records a refund against an existing invoice without changing subscription state', async () => {
        const id = await create();
        await send(new WebhookBuilder().forSubscription(id).forInvoice('inv_refund').build());
        const refund = new WebhookBuilder().withEventId('evt_refund').withType('payment.refunded').forSubscription(id).forInvoice('inv_refund').build();
        const response = await send(refund);
        expect(response.body.subscription.status).toBe('active');
        expect(fx.repository.invoices.get('inv_refund')?.status).toBe('refunded');
    });
});
