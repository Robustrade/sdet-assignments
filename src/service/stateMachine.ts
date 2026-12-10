import { SubscriptionStatus } from './types';

export type LifecycleTrigger =
  | 'TRIAL_CHARGE_SUCCEEDED'
  | 'TRIAL_CHARGE_FAILED'
  | 'RECURRING_CHARGE_FAILED'
  | 'RETRY_CHARGE_SUCCEEDED'
  | 'RETRIES_EXHAUSTED'
  | 'CANCEL';

export class InvalidTransitionError extends Error {
  constructor(from: SubscriptionStatus, trigger: LifecycleTrigger) {
    super(`Invalid transition from '${from}' on '${trigger}'`);
    this.name = 'InvalidTransitionError';
  }
}

const TRANSITIONS: Record<
  SubscriptionStatus,
  Partial<Record<LifecycleTrigger, SubscriptionStatus>>
> = {
  trialing: {
    TRIAL_CHARGE_SUCCEEDED: 'active',
    TRIAL_CHARGE_FAILED: 'past_due',
    CANCEL: 'canceled',
  },
  active: {
    RECURRING_CHARGE_FAILED: 'past_due',
    CANCEL: 'canceled',
  },
  past_due: {
    RETRY_CHARGE_SUCCEEDED: 'active',
    RETRIES_EXHAUSTED: 'canceled',
  },
  canceled: {},
};

export class SubscriptionStateMachine {
  static transition(
    current: SubscriptionStatus,
    trigger: LifecycleTrigger
  ): SubscriptionStatus {
    const next = TRANSITIONS[current]?.[trigger];
    if (!next) {
      throw new InvalidTransitionError(current, trigger);
    }
    return next;
  }

  static canTransition(current: SubscriptionStatus, trigger: LifecycleTrigger): boolean {
    return Boolean(TRANSITIONS[current]?.[trigger]);
  }
}