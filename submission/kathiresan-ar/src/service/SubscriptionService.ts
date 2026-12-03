import type { Clock } from '../domain/clock';
import { DomainError } from '../domain/errors';
import { InvalidTransitionError } from '../domain/lifecycle';
import type { PlanCatalog } from '../domain/plans';
import type { Subscription } from '../domain/types';
import { inTransaction, type Database } from '../persistence/database';
import type { Repositories } from '../persistence/repositories';
import { ProviderTimeoutError, type ChargeResult, type PaymentProvider } from '../provider/PaymentProvider';
import type { BillingRules } from './BillingRules';
import { newId } from './ids';

export interface CreateSubscriptionInput {
  customer_id?: unknown;
  plan?: unknown;
  payment_method_id?: unknown;
}

export type BillingRunResult =
  | { kind: 'skipped'; reason: 'canceled' | 'not_due' | 'awaiting_provider' }
  | { kind: 'charged'; invoiceId: string; outcome: 'succeeded' | 'declined' }
  | { kind: 'pending'; invoiceId: string };

export class SubscriptionService {
  constructor(
    private readonly db: Database,
    private readonly repos: Repositories,
    private readonly plans: PlanCatalog,
    private readonly provider: PaymentProvider,
    private readonly rules: BillingRules,
    private readonly clock: Clock,
  ) {}

  async create(input: CreateSubscriptionInput): Promise<Subscription> {
    const { customerId, planName, paymentMethodId } = this.validate(input);

    const plan = this.plans.find(planName);
    if (!plan) throw new DomainError('UNKNOWN_PLAN', `unknown plan '${planName}'`);
    if (!this.repos.customers.exists(customerId)) {
      throw new DomainError('UNKNOWN_CUSTOMER', `unknown customer '${customerId}'`);
    }
    if (!this.repos.customers.ownsPaymentMethod(customerId, paymentMethodId)) {
      throw new DomainError('INVALID_PAYMENT_METHOD', 'payment method does not belong to customer');
    }

    const now = this.clock.now();
    const onboarding = plan.onboard(now);
    const base = { id: newId('sub'), customerId, plan: plan.name, paymentMethodId };

    if (onboarding.kind === 'trial') {
      const trialEndsAt = onboarding.trialEndsAt.toISOString();
      return this.repos.subscriptions.create(
        { ...base, status: 'trialing', trialEndsAt, nextBillingAt: trialEndsAt },
        { cause: 'created', source: 'api' },
      );
    }

    // charge-upfront plan: nothing is persisted unless the charge succeeds
    const invoiceId = newId('inv');
    const result = await this.chargeOrThrow({
      customerId,
      paymentMethodId,
      amount: plan.price.amount,
      currency: plan.price.currency,
      idempotencyKey: invoiceId,
    });
    if (result.outcome === 'declined') {
      throw new DomainError('PAYMENT_DECLINED', 'initial charge was declined', { decline_code: result.declineCode });
    }

    return inTransaction(this.db, () => {
      const sub = this.repos.subscriptions.create(
        { ...base, status: 'active', trialEndsAt: null, nextBillingAt: plan.nextBillingAfter(now).toISOString() },
        { cause: 'created', source: 'api', reference: invoiceId },
      );
      this.repos.invoices.create({
        id: invoiceId,
        subscriptionId: sub.id,
        amount: plan.price.amount,
        currency: plan.price.currency,
        attempt: 1,
      });
      this.repos.invoices.markPaid(invoiceId, result.providerChargeId);
      return sub;
    });
  }

  get(id: string): Subscription {
    const sub = this.repos.subscriptions.findById(id);
    if (!sub) throw new DomainError('NOT_FOUND', `subscription '${id}' not found`);
    return sub;
  }

  cancel(id: string): Subscription {
    this.get(id);
    try {
      return this.repos.subscriptions.transition(id, 'cancel', { cause: 'canceled_by_customer', source: 'api' });
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        throw new DomainError('INVALID_TRANSITION', err.message);
      }
      throw err;
    }
  }

  /** Stands in for the scheduled billing job. */
  async runBilling(id: string): Promise<BillingRunResult> {
    const sub = this.get(id);
    if (sub.status === 'canceled') return { kind: 'skipped', reason: 'canceled' };
    if (this.repos.invoices.findPending(id)) return { kind: 'skipped', reason: 'awaiting_provider' };

    const due = sub.status === 'past_due' || (sub.nextBillingAt !== null && this.clock.now() >= new Date(sub.nextBillingAt));
    if (!due) return { kind: 'skipped', reason: 'not_due' };

    const plan = this.plans.get(sub.plan);
    const invoice = this.repos.invoices.create({
      id: newId('inv'),
      subscriptionId: sub.id,
      amount: plan.price.amount,
      currency: plan.price.currency,
      attempt: sub.failedAttempts + 1,
    });

    let result: ChargeResult;
    try {
      result = await this.provider.charge({
        customerId: sub.customerId,
        paymentMethodId: sub.paymentMethodId,
        amount: invoice.amount,
        currency: invoice.currency,
        idempotencyKey: invoice.id,
      });
    } catch (err) {
      if (err instanceof ProviderTimeoutError) {
        // leave the invoice pending; the webhook will tell us what really happened
        return { kind: 'pending', invoiceId: invoice.id };
      }
      throw err;
    }

    const ctx = { source: 'billing' as const, reference: invoice.id };
    inTransaction(this.db, () => {
      const fresh = this.get(id);
      if (result.outcome === 'succeeded') {
        this.repos.invoices.markPaid(invoice.id, result.providerChargeId);
        this.rules.paymentSucceeded(fresh, { ...ctx, cause: 'charge_succeeded' });
      } else {
        this.repos.invoices.markFailed(invoice.id);
        this.rules.paymentFailed(fresh, { ...ctx, cause: `charge_declined:${result.declineCode}` });
      }
    });
    return { kind: 'charged', invoiceId: invoice.id, outcome: result.outcome };
  }

  private async chargeOrThrow(req: Parameters<PaymentProvider['charge']>[0]): Promise<ChargeResult> {
    try {
      return await this.provider.charge(req);
    } catch (err) {
      if (err instanceof ProviderTimeoutError) {
        throw new DomainError('PROVIDER_TIMEOUT', 'payment provider timed out');
      }
      throw err;
    }
  }

  private validate(input: CreateSubscriptionInput) {
    const missing = (['customer_id', 'plan', 'payment_method_id'] as const).filter(
      (f) => typeof input?.[f] !== 'string' || (input[f] as string).trim() === '',
    );
    if (missing.length > 0) {
      throw new DomainError('VALIDATION_ERROR', 'invalid request body', {
        fields: missing.map((field) => ({ field, issue: 'required non-empty string' })),
      });
    }
    return {
      customerId: input.customer_id as string,
      planName: input.plan as string,
      paymentMethodId: input.payment_method_id as string,
    };
  }
}
