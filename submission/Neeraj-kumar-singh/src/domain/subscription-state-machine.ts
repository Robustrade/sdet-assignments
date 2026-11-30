import type { SubscriptionStatus, TransitionTrigger } from './types.js';

export class InvalidTransitionError extends Error {
  readonly from: SubscriptionStatus;
  readonly trigger: TransitionTrigger;

  constructor(from: SubscriptionStatus, trigger: TransitionTrigger) {
    super(`Illegal transition: ${from} + ${trigger}`);
    this.name = 'InvalidTransitionError';
    this.from = from;
    this.trigger = trigger;
  }
}

type TransitionTable = Record<SubscriptionStatus, Partial<Record<TransitionTrigger, SubscriptionStatus>>>;

/**
 * The only legal status changes. Call sites must pass a trigger; they cannot
 * write a new status string on their own.
 */
const TRANSITIONS: TransitionTable = {
  trialing: {
    trial_charge_succeeded: 'active',
    trial_charge_failed: 'past_due',
    payment_succeeded: 'active',
    payment_failed: 'past_due',
    cancel: 'canceled',
  },
  active: {
    recurring_charge_failed: 'past_due',
    payment_failed: 'past_due',
    cancel: 'canceled',
  },
  past_due: {
    retry_charge_succeeded: 'active',
    payment_succeeded: 'active',
    retries_exhausted: 'canceled',
  },
  canceled: {},
};

export class SubscriptionStateMachine {
  next(from: SubscriptionStatus, trigger: TransitionTrigger): SubscriptionStatus {
    const to = TRANSITIONS[from][trigger];
    if (!to) {
      throw new InvalidTransitionError(from, trigger);
    }
    return to;
  }

  can(from: SubscriptionStatus, trigger: TransitionTrigger): boolean {
    return TRANSITIONS[from][trigger] !== undefined;
  }
}

/** Edges the assignment diagram requires. Schema checks assert each one. */
export const REQUIRED_LIFECYCLE_EDGES: ReadonlyArray<
  readonly [SubscriptionStatus, TransitionTrigger, SubscriptionStatus]
> = [
  ['trialing', 'trial_charge_succeeded', 'active'],
  ['trialing', 'trial_charge_failed', 'past_due'],
  ['active', 'recurring_charge_failed', 'past_due'],
  ['past_due', 'retry_charge_succeeded', 'active'],
  ['past_due', 'retries_exhausted', 'canceled'],
  ['active', 'cancel', 'canceled'],
  ['trialing', 'cancel', 'canceled'],
];
