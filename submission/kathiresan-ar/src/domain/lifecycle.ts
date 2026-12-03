import type { SubscriptionStatus } from './types';

export type LifecycleTrigger = 'charge_succeeded' | 'charge_failed' | 'retries_exhausted' | 'cancel';

/**
 * The only place that defines which status changes are legal.
 * Anything not listed here is rejected.
 *
 * Two self-loops are intentional:
 *   active   --charge_succeeded--> active    (renewal)
 *   past_due --charge_failed-----> past_due  (retry failed, limit not reached yet)
 */
const TRANSITIONS: Readonly<
  Record<SubscriptionStatus, Readonly<Partial<Record<LifecycleTrigger, SubscriptionStatus>>>>
> = {
  trialing: { charge_succeeded: 'active', charge_failed: 'past_due', cancel: 'canceled' },
  active: { charge_succeeded: 'active', charge_failed: 'past_due', cancel: 'canceled' },
  past_due: { charge_succeeded: 'active', charge_failed: 'past_due', retries_exhausted: 'canceled' },
  canceled: {},
};

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: SubscriptionStatus,
    readonly trigger: LifecycleTrigger,
  ) {
    super(`cannot apply '${trigger}' to a subscription in '${from}'`);
  }
}

export const SubscriptionLifecycle = {
  next(from: SubscriptionStatus, trigger: LifecycleTrigger): SubscriptionStatus {
    const to = TRANSITIONS[from][trigger];
    if (!to) throw new InvalidTransitionError(from, trigger);
    return to;
  },

  canApply(from: SubscriptionStatus, trigger: LifecycleTrigger): boolean {
    return TRANSITIONS[from][trigger] !== undefined;
  },

  allStatuses(): SubscriptionStatus[] {
    return Object.keys(TRANSITIONS) as SubscriptionStatus[];
  },

  allTriggers(): LifecycleTrigger[] {
    return ['charge_succeeded', 'charge_failed', 'retries_exhausted', 'cancel'];
  },
};
