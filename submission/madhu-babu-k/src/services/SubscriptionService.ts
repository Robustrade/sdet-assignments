import type { Database } from 'better-sqlite3';
import type { Clock } from '../clock';
import { getPlan, type Plan } from '../domain/plans';
import { newId } from '../ids';
import { PaymentTimeoutError, type ChargeRequest, type ChargeResult, type PaymentProvider } from '../payment/PaymentProvider';
import { CustomerRepository } from '../repositories/CustomerRepository';
import { InvoiceRepository, type Invoice } from '../repositories/InvoiceRepository';
import { PaymentRepository } from '../repositories/PaymentRepository';
import { SubscriptionRepository, type Subscription } from '../repositories/SubscriptionRepository';
import { ServiceError } from './errors';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CreateSubscriptionInput {
  customerId: string;
  planId: string;
  paymentMethodId: string;
}

/** API response shape, STRATEGY.md 5. */
export interface SubscriptionView {
  id: string;
  customerId: string;
  planId: string;
  status: Subscription['status'];
  trialEndsAt: string | null;
  canceledAt: string | null;
  latestInvoice: Pick<Invoice, 'id' | 'amount' | 'currency' | 'status'> | null;
}

export class SubscriptionService {
  private readonly customers: CustomerRepository;
  private readonly subscriptions: SubscriptionRepository;
  private readonly invoices: InvoiceRepository;
  private readonly payments: PaymentRepository;

  constructor(
    private readonly db: Database,
    private readonly provider: PaymentProvider,
    private readonly clock: Clock,
  ) {
    this.customers = new CustomerRepository(db);
    this.subscriptions = new SubscriptionRepository(db);
    this.invoices = new InvoiceRepository(db);
    this.payments = new PaymentRepository(db);
  }

  async create(input: CreateSubscriptionInput): Promise<SubscriptionView> {
    const plan = this.checkBusinessRules(input);
    const now = this.clock.now();
    const at = now.toISOString();
    const base = {
      id: newId('sub'),
      customerId: input.customerId,
      planId: plan.id,
      paymentMethodId: input.paymentMethodId,
      createdAt: at,
    };

    if (plan.trialDays > 0) {
      const trialEndsAt = new Date(now.getTime() + plan.trialDays * DAY_MS).toISOString();
      this.subscriptions.insert({ ...base, trialEndsAt }, 'trialing', { trigger: 'create', at });
      return this.get(base.id)!;
    }

    // A4/A5: charge first (async), then write subscription + invoice + payment in one transaction,
    // so a failed request leaves no partial rows.
    const invoiceId = newId('inv');
    const result = await this.chargeOrTimeout({
      amount: plan.amount,
      currency: plan.currency,
      customerId: input.customerId,
      paymentMethodId: input.paymentMethodId,
      idempotencyKey: invoiceId,
    });

    this.db.transaction(() => {
      if (result === 'timeout') {
        // A6: outcome unknown – invoice stays pending, no payment row, subscription is unpaid.
        this.subscriptions.insert({ ...base, trialEndsAt: null }, 'past_due', { trigger: 'create', at });
        this.invoices.insert({ id: invoiceId, subscriptionId: base.id, amount: plan.amount, currency: plan.currency, status: 'pending', createdAt: at });
        return;
      }
      const succeeded = result.status === 'succeeded';
      this.subscriptions.insert({ ...base, trialEndsAt: null }, succeeded ? 'active' : 'past_due', { trigger: 'create', at });
      this.invoices.insert({
        id: invoiceId,
        subscriptionId: base.id,
        amount: plan.amount,
        currency: plan.currency,
        status: succeeded ? 'paid' : 'failed',
        createdAt: at,
      });
      this.payments.insert({
        id: newId('pay'),
        invoiceId,
        providerChargeId: result.chargeId,
        amount: plan.amount,
        status: succeeded ? 'succeeded' : 'failed',
        failureReason: result.status === 'declined' ? result.reason : null,
        createdAt: at,
      });
    })();
    return this.get(base.id)!;
  }

  /** Only PaymentTimeoutError is an expected outcome; any other provider error propagates (500, nothing written). */
  private async chargeOrTimeout(request: ChargeRequest): Promise<ChargeResult | 'timeout'> {
    try {
      return await this.provider.charge(request);
    } catch (err) {
      if (err instanceof PaymentTimeoutError) return 'timeout';
      throw err;
    }
  }

  /** 422 checks, all before any write or provider call. */
  private checkBusinessRules(input: CreateSubscriptionInput): Plan {
    const plan = getPlan(input.planId);
    if (!plan) throw new ServiceError(422, 'UNKNOWN_PLAN', `Unknown plan ${input.planId}`);
    if (!this.customers.exists(input.customerId)) {
      throw new ServiceError(422, 'UNKNOWN_CUSTOMER', `Unknown customer ${input.customerId}`);
    }
    const owner = this.customers.paymentMethodOwner(input.paymentMethodId);
    if (owner === undefined) {
      throw new ServiceError(422, 'UNKNOWN_PAYMENT_METHOD', `Unknown payment method ${input.paymentMethodId}`);
    }
    if (owner !== input.customerId) {
      throw new ServiceError(422, 'PAYMENT_METHOD_NOT_OWNED', `Payment method ${input.paymentMethodId} does not belong to ${input.customerId}`);
    }
    return plan;
  }

  get(id: string): SubscriptionView | undefined {
    const sub = this.subscriptions.findById(id);
    if (!sub) return undefined;
    const inv = this.invoices.latestFor(id);
    return {
      id: sub.id,
      customerId: sub.customerId,
      planId: sub.planId,
      status: sub.status,
      trialEndsAt: sub.trialEndsAt,
      canceledAt: sub.canceledAt,
      latestInvoice: inv ? { id: inv.id, amount: inv.amount, currency: inv.currency, status: inv.status } : null,
    };
  }
}
