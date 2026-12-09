/**
 * Subscription lifecycle as an explicit transition table (State pattern, table form).
 *
 * This is the ONLY place that decides whether a status change is allowed.
 * Nothing else in the code base computes a new status; callers ask `nextStatus()`
 * and get either the target state or an InvalidTransitionError.
 */

export const ALL_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof ALL_STATUSES)[number];

/** Business events that can move a subscription. Named after *why* it moves, not *where* it goes. */
export const ALL_EVENTS = [
  'FIRST_CHARGE_SUCCEEDED', // trial ended (or no trial) and the first charge went through
  'FIRST_CHARGE_FAILED', // trial ended (or no trial) and the first charge was declined
  'RECURRING_CHARGE_FAILED', // a renewal charge was declined
  'RETRY_SUCCEEDED', // a retry of a failed charge went through
  'RETRIES_EXHAUSTED', // the last allowed retry was declined
  'CANCEL_REQUESTED', // customer / API cancel
] as const;
export type LifecycleEvent = (typeof ALL_EVENTS)[number];

export interface Transition {
  readonly from: SubscriptionStatus;
  readonly event: LifecycleEvent;
  readonly to: SubscriptionStatus;
}

const t = (from: SubscriptionStatus, event: LifecycleEvent, to: SubscriptionStatus): Transition =>
  Object.freeze({ from, event, to });

export const TRANSITIONS: readonly Transition[] = Object.freeze([
  t('trialing', 'FIRST_CHARGE_SUCCEEDED', 'active'),
  t('trialing', 'FIRST_CHARGE_FAILED', 'past_due'),
  t('active', 'RECURRING_CHARGE_FAILED', 'past_due'),
  t('past_due', 'RETRY_SUCCEEDED', 'active'),
  t('past_due', 'RETRIES_EXHAUSTED', 'canceled'),
  t('active', 'CANCEL_REQUESTED', 'canceled'),
  t('trialing', 'CANCEL_REQUESTED', 'canceled'),
]);

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: SubscriptionStatus,
    readonly event: LifecycleEvent,
  ) {
    super(`Invalid transition: ${from} --${event}--> (not allowed)`);
    this.name = 'InvalidTransitionError';
  }
}

function find(from: SubscriptionStatus, event: LifecycleEvent): Transition | undefined {
  return TRANSITIONS.find((tr) => tr.from === from && tr.event === event);
}

export function canTransition(from: SubscriptionStatus, event: LifecycleEvent): boolean {
  return find(from, event) !== undefined;
}

export function nextStatus(from: SubscriptionStatus, event: LifecycleEvent): SubscriptionStatus {
  const transition = find(from, event);
  if (!transition) throw new InvalidTransitionError(from, event);
  return transition.to;
}
