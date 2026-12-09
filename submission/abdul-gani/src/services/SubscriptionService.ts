import { findPlan } from '../domain/plans';
import { InvalidTransitionError } from '../domain/subscriptionStateMachine';
import { BillingRepository } from '../persistence/BillingRepository';
import type { SubscriptionRow } from '../persistence/rows';
import type { Db } from '../persistence/schema';
import { SubscriptionRepository } from '../persistence/SubscriptionRepository';
import type { Clock } from '../shared/clock';
import { newId } from '../shared/ids';
import type { BillingService } from './BillingService';

/** A business-rule failure the API maps to an HTTP status. */
export class DomainError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export interface CreateSubscriptionInput {
  customer_id: string;
  plan: string;
  payment_method_id: string;
}

export class SubscriptionService {
  private readonly subscriptions: SubscriptionRepository;
  private readonly billingRepo: BillingRepository;

  constructor(
    private readonly db: Db,
    private readonly billing: BillingService,
    private readonly clock: Clock,
  ) {
    this.subscriptions = new SubscriptionRepository(db);
    this.billingRepo = new BillingRepository(db);
  }

  /**
   * Validates everything BEFORE writing anything, so a rejected request leaves no rows
   * and makes no provider call. Plans that charge at signup are billed in the same request.
   */
  async create(input: CreateSubscriptionInput): Promise<SubscriptionRow> {
    const plan = findPlan(input.plan);
    if (!plan) throw new DomainError(422, 'unknown_plan', `Unknown plan '${input.plan}'`);

    const customer = this.db.prepare('SELECT id FROM customers WHERE id = ?').get(input.customer_id);
    if (!customer) throw new DomainError(422, 'unknown_customer', `Unknown customer '${input.customer_id}'`);

    const method = this.db
      .prepare('SELECT id FROM payment_methods WHERE id = ? AND customer_id = ?')
      .get(input.payment_method_id, input.customer_id);
    if (!method) {
      throw new DomainError(
        422,
        'invalid_payment_method',
        `Payment method '${input.payment_method_id}' does not belong to customer '${input.customer_id}'`,
      );
    }

    const now = this.clock.now();
    const firstChargeAt = plan.firstChargeAt(now);
    const sub = this.subscriptions.insert(
      {
        id: newId('sub'),
        customer_id: input.customer_id,
        payment_method_id: input.payment_method_id,
        plan: plan.code,
        price_amount: plan.price.amount,
        currency: plan.price.currency,
        trial_ends_at: plan.chargesAtSignup ? null : firstChargeAt.toISOString(),
        current_period_start: null,
        current_period_end: null,
        next_charge_at: firstChargeAt.toISOString(),
        created_at: now.toISOString(),
      },
      'api',
    );

    return plan.chargesAtSignup ? this.billing.bill(sub.id) : sub;
  }

  get(id: string): SubscriptionRow {
    const sub = this.subscriptions.find(id);
    if (!sub) throw new DomainError(404, 'not_found', `Subscription '${id}' not found`);
    return sub;
  }

  /** Cancel stops future billing: no next charge, open invoice voided. Irreversible. */
  cancel(id: string): SubscriptionRow {
    this.get(id);
    const now = this.clock.now();
    try {
      return this.db.transaction(() => {
        const canceled = this.subscriptions.applyTransition(id, 'CANCEL_REQUESTED', now, 'api', null, {
          canceled_at: now.toISOString(),
          next_charge_at: null,
        });
        const open = this.billingRepo.findOpenInvoice(id);
        if (open) this.billingRepo.markInvoice(open.id, 'void', now);
        this.billingRepo.notify(id, 'subscription_canceled', id, now);
        return canceled;
      })();
    } catch (error) {
      if (error instanceof InvalidTransitionError) {
        throw new DomainError(409, 'invalid_transition', `Cannot cancel a subscription that is ${error.from}`);
      }
      throw error;
    }
  }
}
