import type { Database } from 'better-sqlite3';
import type { Clock } from '../clock';
import { getPlan, type Plan } from '../domain/plans';
import { newId } from '../ids';
import { PaymentTimeoutError, type ChargeRequest, type ChargeResult, type PaymentProvider } from '../payment/PaymentProvider';
import { CustomerRepository } from '../repositories/CustomerRepository';
import { InvoiceRepository, type Invoice, type InvoiceStatus } from '../repositories/InvoiceRepository';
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

function invoiceStatusFor(result: ChargeResult | 'timeout'): InvoiceStatus {
  if (result === 'timeout') return 'pending';
  return result.status === 'succeeded' ? 'paid' : 'failed';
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
    const meta = { trigger: 'create', at };
    const sub = {
      id: newId('sub'),
      customerId: input.customerId,
      planId: plan.id,
      paymentMethodId: input.paymentMethodId,
      trialEndsAt: null as string | null,
      createdAt: at,
    };

    if (plan.trialDays > 0) {
      sub.trialEndsAt = new Date(now.getTime() + plan.trialDays * DAY_MS).toISOString();
      this.subscriptions.insert(sub, 'trialing', meta);
      return this.get(sub.id)!;
    }

    // Charge first, then write everything in one transaction, so a failed request leaves no partial rows.
    const invoiceId = newId('inv');
    const result = await this.chargeOrTimeout({
      amount: plan.amount,
      currency: plan.currency,
      customerId: input.customerId,
      paymentMethodId: input.paymentMethodId,
      idempotencyKey: invoiceId,
    });
    const paid = result !== 'timeout' && result.status === 'succeeded';

    this.db.transaction(() => {
      this.subscriptions.insert(sub, paid ? 'active' : 'past_due', meta);
      this.invoices.insert({
        id: invoiceId,
        subscriptionId: sub.id,
        amount: plan.amount,
        currency: plan.currency,
        status: invoiceStatusFor(result),
        createdAt: at,
      });
      // A6: on timeout the outcome is unknown, so no payment row is written.
      if (result === 'timeout') return;
      this.payments.insert({
        id: newId('pay'),
        invoiceId,
        providerChargeId: result.chargeId,
        amount: plan.amount,
        status: paid ? 'succeeded' : 'failed',
        failureReason: result.status === 'declined' ? result.reason : null,
        createdAt: at,
      });
    })();
    return this.get(sub.id)!;
  }

  /** A timeout is an expected outcome (A6). Any other provider error propagates: 500, nothing written. */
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

  cancel(id: string): SubscriptionView {
    const sub = this.subscriptions.findById(id);
    if (!sub) throw new ServiceError(404, 'SUBSCRIPTION_NOT_FOUND', `Subscription ${id} not found`);
    if (sub.status === 'canceled') throw new ServiceError(409, 'ALREADY_CANCELED', `Subscription ${id} is already canceled`);
    this.subscriptions.applyTransition(id, 'canceled', { trigger: 'cancel', at: this.clock.now().toISOString() });
    return this.get(id)!;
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
