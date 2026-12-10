import crypto from 'crypto';
import { PaymentProvider } from './paymentProviders';
import { DomainValidationError, PlanStrategyFactory } from './planStratrgy';
import { BillingRepository } from './repositry';
import { LifecycleTrigger, SubscriptionStateMachine } from './stateMachine';
import { SubscriptionRecord, SubscriptionStatus, WebhookEventType } from './types';

export interface CreateSubscriptionInput {
  customer_id?: string;
  plan?: string;
  payment_method_id?: string;
}

export interface WebhookPayload {
  event_id: string;
  type: WebhookEventType;
  subscription_id: string;
  invoice_id: string;
  amount: number;
  currency: string;
}

const MAX_RETRIES = 3;

export class BillingService {
  constructor(
    private readonly repo: BillingRepository,
    private readonly provider: PaymentProvider
  ) {}

  async createSubscription(input: CreateSubscriptionInput): Promise<SubscriptionRecord> {
    if (!input.customer_id?.trim()) {
      throw new DomainValidationError('customer_id is required');
    }
    if (!input.payment_method_id?.trim()) {
      throw new DomainValidationError('payment_method_id is required');
    }
    if (!input.plan?.trim()) {
      throw new DomainValidationError('plan is required');
    }

    const planStrategy = PlanStrategyFactory.resolve(input.plan);
    const config = planStrategy.getConfig();
    const now = new Date().toISOString();
    const subId = `sub_${crypto.randomUUID().slice(0, 8)}`;

    let initialStatus: SubscriptionStatus = 'trialing';
    let retryCount = 0;

    if (planStrategy.requiresImmediateCharge()) {
      const invoiceId = `inv_${crypto.randomUUID().slice(0, 8)}`;
      try {
        const result = await this.provider.charge({
          customerId: input.customer_id,
          paymentMethodId: input.payment_method_id,
          amount: config.priceCents,
          currency: config.currency,
          idempotencyKey: `${subId}_${invoiceId}`,
        });

        if (result.status === 'succeeded') {
          initialStatus = SubscriptionStateMachine.transition('trialing', 'TRIAL_CHARGE_SUCCEEDED');
          this.repo.saveInvoice({
            id: invoiceId,
            subscription_id: subId,
            amount: config.priceCents,
            currency: config.currency,
            status: 'paid',
            provider_ref: result.providerRef ?? null,
            created_at: now,
          });
        } else {
          initialStatus = SubscriptionStateMachine.transition('trialing', 'TRIAL_CHARGE_FAILED');
          retryCount = 1;
          this.repo.saveInvoice({
            id: invoiceId,
            subscription_id: subId,
            amount: config.priceCents,
            currency: config.currency,
            status: 'failed',
            provider_ref: null,
            created_at: now,
          });
        }
      } catch {
        initialStatus = SubscriptionStateMachine.transition('trialing', 'TRIAL_CHARGE_FAILED');
        retryCount = 1;
        this.repo.saveInvoice({
          id: invoiceId,
          subscription_id: subId,
          amount: config.priceCents,
          currency: config.currency,
          status: 'failed',
          provider_ref: null,
          created_at: now,
        });
      }
    }

    const record: SubscriptionRecord = {
      id: subId,
      customer_id: input.customer_id,
      plan: config.name,
      payment_method_id: input.payment_method_id,
      status: initialStatus,
      retry_count: retryCount,
      created_at: now,
      updated_at: now,
    };

    this.repo.saveSubscription(record);
    this.repo.appendAuditLog(subId, null, initialStatus, 'subscription_created');
    return record;
  }

  getSubscription(id: string): SubscriptionRecord | undefined {
    return this.repo.findSubscriptionById(id);
  }

  cancelSubscription(id: string): SubscriptionRecord {
    const sub = this.repo.findSubscriptionById(id);
    if (!sub) {
      throw new DomainValidationError(`Subscription not found: ${id}`);
    }

    const nextStatus = SubscriptionStateMachine.transition(sub.status, 'CANCEL');
    this.repo.updateSubscriptionStatus(sub.id, nextStatus, sub.retry_count);
    this.repo.appendAuditLog(sub.id, sub.status, nextStatus, 'api_cancel');
    return this.repo.findSubscriptionById(id)!;
  }

  processWebhook(payload: WebhookPayload): { status: string } {
    if (this.repo.hasProcessedWebhook(payload.event_id)) {
      return { status: 'duplicate_ignored' };
    }

    const sub = this.repo.findSubscriptionById(payload.subscription_id);
    if (!sub) {
      throw new DomainValidationError(`Unknown subscription: ${payload.subscription_id}`);
    }

    const existingInvoice = this.repo.findInvoiceById(payload.invoice_id);
    if (existingInvoice?.status === 'paid' && payload.type === 'payment.failed') {
      this.repo.recordWebhookEvent({
        event_id: payload.event_id,
        event_type: payload.type,
        subscription_id: sub.id,
        outcome: 'transition_rejected',
        processed_at: new Date().toISOString(),
      });
      return { status: 'out_of_order_ignored' };
    }

    let trigger: LifecycleTrigger | null = null;
    let nextRetryCount = sub.retry_count;

    if (payload.type === 'payment.succeeded') {
      trigger = sub.status === 'trialing' ? 'TRIAL_CHARGE_SUCCEEDED' : 'RETRY_CHARGE_SUCCEEDED';
      nextRetryCount = 0;
    } else if (payload.type === 'payment.failed') {
      if (sub.status === 'trialing') {
        trigger = 'TRIAL_CHARGE_FAILED';
        nextRetryCount = 1;
      } else if (sub.status === 'active') {
        trigger = 'RECURRING_CHARGE_FAILED';
        nextRetryCount = 1;
      } else if (sub.status === 'past_due') {
        nextRetryCount = sub.retry_count + 1;
        if (nextRetryCount >= MAX_RETRIES) {
          trigger = 'RETRIES_EXHAUSTED';
        } else {
          this.repo.updateSubscriptionStatus(sub.id, 'past_due', nextRetryCount);
          this.repo.saveInvoice({
            id: payload.invoice_id,
            subscription_id: sub.id,
            amount: payload.amount,
            currency: payload.currency,
            status: 'failed',
            provider_ref: payload.event_id,
            created_at: new Date().toISOString(),
          });
          this.repo.recordWebhookEvent({
            event_id: payload.event_id,
            event_type: payload.type,
            subscription_id: sub.id,
            outcome: 'processed',
            processed_at: new Date().toISOString(),
          });
          return { status: 'processed' };
        }
      } else {
        trigger = 'RECURRING_CHARGE_FAILED';
      }
    } else if (payload.type === 'payment.refunded') {
      if (sub.status === 'canceled') {
        this.repo.recordWebhookEvent({
          event_id: payload.event_id,
          event_type: payload.type,
          subscription_id: sub.id,
          outcome: 'transition_rejected',
          processed_at: new Date().toISOString(),
        });
        return { status: 'transition_rejected' };
      }
      this.repo.saveInvoice({
        id: payload.invoice_id,
        subscription_id: sub.id,
        amount: payload.amount,
        currency: payload.currency,
        status: 'refunded',
        provider_ref: payload.event_id,
        created_at: new Date().toISOString(),
      });
      this.repo.recordWebhookEvent({
        event_id: payload.event_id,
        event_type: payload.type,
        subscription_id: sub.id,
        outcome: 'processed',
        processed_at: new Date().toISOString(),
      });
      return { status: 'processed' };
    }

    if (!trigger || !SubscriptionStateMachine.canTransition(sub.status, trigger)) {
      this.repo.recordWebhookEvent({
        event_id: payload.event_id,
        event_type: payload.type,
        subscription_id: sub.id,
        outcome: 'transition_rejected',
        processed_at: new Date().toISOString(),
      });
      return { status: 'transition_rejected' };
    }

    const nextStatus = SubscriptionStateMachine.transition(sub.status, trigger);
    this.repo.updateSubscriptionStatus(sub.id, nextStatus, nextRetryCount);

    if (!existingInvoice) {
      this.repo.saveInvoice({
        id: payload.invoice_id,
        subscription_id: sub.id,
        amount: payload.amount,
        currency: payload.currency,
        status: payload.type === 'payment.succeeded' ? 'paid' : 'failed',
        provider_ref: payload.event_id,
        created_at: new Date().toISOString(),
      });
    }

    this.repo.recordWebhookEvent({
      event_id: payload.event_id,
      event_type: payload.type,
      subscription_id: sub.id,
      outcome: 'processed',
      processed_at: new Date().toISOString(),
    });
    this.repo.appendAuditLog(sub.id, sub.status, nextStatus, `webhook:${payload.type}`);

    return { status: 'processed' };
  }
}