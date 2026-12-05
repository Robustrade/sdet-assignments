import request from 'supertest';
import { Express } from 'express';
import { createHmac } from 'node:crypto';

import {
    CreateSubscriptionRequest
} from '../../src/models/types';

import {
    WebhookEventPayload
} from '../../src/services/WebhookService';

export class SubscriptionApi {

    constructor(
        private readonly app: Express,
        private readonly webhookSecret: string
    ) { }

    public create(
        payload: CreateSubscriptionRequest
    ) {

        return request(this.app)
            .post('/subscriptions')
            .send(payload);

    }

    public get(subscriptionId: string) {

        return request(this.app)
            .get(`/subscriptions/${subscriptionId}`);

    }

    public bill(subscriptionId: string) {

        return request(this.app)
            .post(`/subscriptions/${subscriptionId}/bill`);

    }

    public retry(subscriptionId: string) {

        return request(this.app)
            .post(`/subscriptions/${subscriptionId}/retry`);

    }

    public cancel(subscriptionId: string) {

        return request(this.app)
            .post(`/subscriptions/${subscriptionId}/cancel`);

    }

    public getInvoices(subscriptionId: string) {

        return request(this.app)
            .get(`/subscriptions/${subscriptionId}/invoices`);

    }

    public getPayments(subscriptionId: string) {

        return request(this.app)
            .get(`/subscriptions/${subscriptionId}/payments`);

    }

    public sendWebhook(event: WebhookEventPayload) {

        const body = JSON.stringify(event);

        const signature = createHmac(
            'sha256',
            this.webhookSecret
        )
            .update(body)
            .digest('hex');

        return request(this.app)
            .post('/webhooks/payment-provider')
            .set('Content-Type', 'application/json')
            .set('X-Webhook-Signature', signature)
            .send(body);

    }

    public changePlan(
        subscriptionId: string,
        plan?: string
    ) {

        return request(this.app)
            .patch(`/subscriptions/${subscriptionId}/plan`)
            .send({ plan });

    }

}
