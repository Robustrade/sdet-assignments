import { randomUUID } from 'node:crypto';
import { DomainError } from '../domain/errors';
import { SubscriptionStateMachine } from '../domain/subscription-state';
import { AuditEntry, Invoice, Plan, Subscription, WebhookEvent } from '../domain/types';
import { InMemoryRepository } from '../infrastructure/repository';
import { PaymentProvider } from '../infrastructure/payment-provider';
// Application layer: coordinates domain rules, persistence and the payment-provider adapter.
export class SubscriptionService {
    private readonly state = new SubscriptionStateMachine();
    constructor(private readonly repo: InMemoryRepository, private readonly provider: PaymentProvider) { }
    /** Validates the request, creates a trial subscription and optionally charges immediately. */
    async create(input: {
        customer_id: string;
        plan: string;
        payment_method_id: string;
    }): Promise<Subscription> {
        if (!input.customer_id || !this.repo.customers.has(input.customer_id))
            throw new DomainError('Unknown or missing customer');
        if (!input.payment_method_id || !input.payment_method_id.startsWith('pm_'))
            throw new DomainError('Invalid or missing payment method');
        const plan = this.repo.plans.get(input.plan);
        if (!plan)
            throw new DomainError('Unknown plan');
        const now = new Date().toISOString();
        const sub: Subscription = {
            id: `sub_${randomUUID().slice(0, 8)}`,
            customerId: input.customer_id,
            plan: plan.code,
            paymentMethodId: input.payment_method_id,
            status: 'trialing',
            createdAt: now,
            updatedAt: now
        };
        this.repo.subscriptions.set(sub.id, sub);
        if (plan.chargeImmediately)
            await this.initialCharge(sub, plan);
        return { ...sub };
    }
    /** Uses a stable idempotency key so provider retries do not create duplicate charges. */
    private async initialCharge(sub: Subscription, plan: Plan): Promise<void> {
        try {
            const result = await this.provider.charge({
                customerId: sub.customerId,
                paymentMethodId: sub.paymentMethodId,
                amount: plan.amount,
                currency: plan.currency,
                idempotencyKey: `initial:${sub.id}`
            });
            const invoice = this.invoice(sub.id, plan, result.outcome === 'success' ? 'paid' : 'failed', result.reference);
            this.transition(sub, result.outcome === 'success' ? 'active' : 'past_due', 'initial payment');
            this.repo.invoices.set(invoice.id, invoice);
        }
        catch {
            const invoice = this.invoice(sub.id, plan, 'failed');
            this.repo.invoices.set(invoice.id, invoice);
            if (sub.status === 'trialing')
                this.transition(sub, 'past_due', 'initial payment timeout');
        }
    }
    /** Returns a copy so callers cannot mutate the repository's stored object directly. */
    get(id: string): Subscription {
        const sub = this.repo.subscriptions.get(id);
        if (!sub)
            throw new DomainError('Subscription not found', 404);
        return { ...sub };
    }
    cancel(id: string): Subscription {
        const sub = this.getMutable(id);
        this.transition(sub, 'canceled', 'customer cancellation');
        return { ...sub };
    }
    /** Applies a verified provider event. Signature verification is performed by the HTTP layer. */
    async handleWebhook(event: WebhookEvent): Promise<{
        duplicate: boolean;
        subscription: Subscription;
    }> {
        if (this.repo.webhookEvents.has(event.eventId))
            return { duplicate: true, subscription: this.get(event.subscriptionId) };
        const sub = this.getMutable(event.subscriptionId);
        // Persist event receipt even when it is a validly signed but stale/no-op event.
        this.repo.webhookEvents.set(event.eventId, { event: { ...event }, processed: false });
        const existing = this.repo.invoices.get(event.invoiceId);
        // Canceled subscriptions are terminal: late payment events must not reactivate them.
        if (sub.status === 'canceled') {
            // The event was safely evaluated, even though it caused no state change.
            this.repo.webhookEvents.get(event.eventId)!.processed = true;
            return { duplicate: false, subscription: { ...sub } };
        }
        // A late failure notification must not overwrite an invoice already marked as paid.
        if (existing?.status === 'paid' && event.type === 'payment.failed') {
            // Mark ignored stale events as processed so they are not left in a pending state.
            this.repo.webhookEvents.get(event.eventId)!.processed = true;
            return { duplicate: false, subscription: { ...sub } };
        }
        if (event.type === 'payment.succeeded') {
            if (sub.status === 'trialing' || sub.status === 'past_due')
                this.transition(sub, 'active', event.type);
            this.repo.invoices.set(event.invoiceId, {
                id: event.invoiceId,
                subscriptionId: sub.id,
                amount: event.amount,
                currency: event.currency,
                status: 'paid',
                providerReference: `webhook:${event.eventId}`,
                createdAt: new Date().toISOString()
            });
        }
        else if (event.type === 'payment.failed') {
            if (sub.status === 'trialing' || sub.status === 'active')
                this.transition(sub, 'past_due', event.type);
            this.repo.invoices.set(event.invoiceId, {
                id: event.invoiceId,
                subscriptionId: sub.id,
                amount: event.amount,
                currency: event.currency,
                status: 'failed',
                createdAt: new Date().toISOString()
            });
        }
        else if (event.type === 'payment.refunded') {
            if (existing)
                this.repo.invoices.set(event.invoiceId, { ...existing, status: 'refunded' });
        }
        this.repo.webhookEvents.get(event.eventId)!.processed = true;
        return { duplicate: false, subscription: { ...sub } };
    }
    private getMutable(id: string): Subscription {
        const sub = this.repo.subscriptions.get(id);
        if (!sub)
            throw new DomainError('Subscription not found', 404);
        return sub;
    }
    /** Centralizes state changes and records an audit entry for every successful transition. */
    private transition(sub: Subscription, to: Subscription['status'], reason: string): void {
        const from = sub.status;
        sub.status = this.state.transition(from, to);
        sub.updatedAt = new Date().toISOString();
        const audit: AuditEntry = {
            id: randomUUID(),
            subscriptionId: sub.id,
            from,
            to,
            reason,
            createdAt: sub.updatedAt
        };
        this.repo.audit.push(audit);
    }
    private invoice(subscriptionId: string, plan: Plan, status: Invoice['status'], providerReference?: string): Invoice {
        return {
            id: `inv_${randomUUID().slice(0, 8)}`,
            subscriptionId,
            amount: plan.amount,
            currency: plan.currency,
            status,
            providerReference,
            createdAt: new Date().toISOString()
        };
    }
}
