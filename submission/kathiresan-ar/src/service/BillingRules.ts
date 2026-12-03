import type { Clock } from '../domain/clock';
import type { PlanCatalog } from '../domain/plans';
import type { Subscription } from '../domain/types';
import type { AuditContext, Repositories } from '../persistence/repositories';

/**
 * What happens to a subscription once a charge outcome is known.
 * Shared by the billing run (synchronous provider result) and the webhook processor
 * (asynchronous result), so both paths follow exactly the same rules.
 */
export class BillingRules {
  constructor(
    private readonly repos: Repositories,
    private readonly plans: PlanCatalog,
    private readonly clock: Clock,
    readonly maxPaymentAttempts: number,
  ) {}

  paymentSucceeded(sub: Subscription, ctx: AuditContext): Subscription {
    const plan = this.plans.get(sub.plan);
    return this.repos.subscriptions.transition(sub.id, 'charge_succeeded', ctx, {
      failedAttempts: 0,
      nextBillingAt: plan.nextBillingAfter(this.clock.now()).toISOString(),
    });
  }

  paymentFailed(sub: Subscription, ctx: AuditContext): Subscription {
    const attempts = sub.failedAttempts + 1;
    const exhausted = sub.status === 'past_due' && attempts >= this.maxPaymentAttempts;
    return this.repos.subscriptions.transition(sub.id, exhausted ? 'retries_exhausted' : 'charge_failed', ctx, {
      failedAttempts: attempts,
      nextBillingAt: exhausted ? null : sub.nextBillingAt,
    });
  }
}
