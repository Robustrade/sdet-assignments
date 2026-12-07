/**
 * Subscription lifecycle — State pattern expressed as an explicit, frozen transition table.
 *
 * The table is the single source of truth for which status changes are legal. Nothing in the
 * codebase writes `subscriptions.status` except SubscriptionRepository.transition(), which asks
 * this machine for the next state. An illegal transition therefore cannot be "accidentally"
 * persisted from some other call site — it throws before any SQL runs.
 */

export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const LIFECYCLE_EVENTS = [
  'FIRST_CHARGE_SUCCEEDED', // trial ended (or immediate-charge plan) and the first charge succeeded
  'FIRST_CHARGE_FAILED', //    ... and the first charge failed
  'RENEWAL_CHARGE_FAILED', //  recurring charge on an active subscription failed
  'RETRY_SUCCEEDED', //        a dunning retry succeeded
  'RETRIES_EXHAUSTED', //      the last allowed retry failed
  'CANCEL_REQUESTED', //       customer/API cancellation
] as const;
export type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];

export const INITIAL_STATUS: SubscriptionStatus = 'trialing';

type TransitionTable = Readonly<
  Record<SubscriptionStatus, Readonly<Partial<Record<LifecycleEvent, SubscriptionStatus>>>>
>;

export const TRANSITIONS: TransitionTable = Object.freeze({
  trialing: Object.freeze({
    FIRST_CHARGE_SUCCEEDED: 'active',
    FIRST_CHARGE_FAILED: 'past_due',
    CANCEL_REQUESTED: 'canceled',
  }),
  active: Object.freeze({
    RENEWAL_CHARGE_FAILED: 'past_due',
    CANCEL_REQUESTED: 'canceled',
  }),
  past_due: Object.freeze({
    RETRY_SUCCEEDED: 'active',
    RETRIES_EXHAUSTED: 'canceled',
  }),
  canceled: Object.freeze({}), // terminal
} as const);

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: SubscriptionStatus,
    readonly event: LifecycleEvent,
  ) {
    super(`Invalid transition: ${event} is not allowed from '${from}'`);
    this.name = 'InvalidTransitionError';
  }
}

export interface Transition {
  from: SubscriptionStatus;
  event: LifecycleEvent;
  to: SubscriptionStatus;
}

export class SubscriptionStateMachine {
  static canApply(from: SubscriptionStatus, event: LifecycleEvent): boolean {
    return TRANSITIONS[from][event] !== undefined;
  }

  static next(from: SubscriptionStatus, event: LifecycleEvent): SubscriptionStatus {
    const to = TRANSITIONS[from][event];
    if (to === undefined) throw new InvalidTransitionError(from, event);
    return to;
  }

  static isTerminal(status: SubscriptionStatus): boolean {
    return Object.keys(TRANSITIONS[status]).length === 0;
  }

  static validTransitions(): Transition[] {
    return SUBSCRIPTION_STATUSES.flatMap((from) =>
      (Object.entries(TRANSITIONS[from]) as [LifecycleEvent, SubscriptionStatus][]).map(
        ([event, to]) => ({ from, event, to }),
      ),
    );
  }
}
