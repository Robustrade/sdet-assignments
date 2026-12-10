export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';

export type TransitionTrigger =
  | 'trial_charge_succeeded'
  | 'trial_charge_failed'
  | 'recurring_charge_failed'
  | 'retry_charge_succeeded'
  | 'retries_exhausted'
  | 'cancel';

const ALLOWED: Record<SubscriptionStatus, Partial<Record<TransitionTrigger, SubscriptionStatus>>> = {
  trialing: {
    trial_charge_succeeded: 'active',
    trial_charge_failed: 'past_due',
    cancel: 'canceled',
  },
  active: {
    recurring_charge_failed: 'past_due',
    cancel: 'canceled',
  },
  past_due: {
    retry_charge_succeeded: 'active',
    retries_exhausted: 'canceled',
  },
  canceled: {},
};

export function nextStatus(
  current: SubscriptionStatus,
  trigger: TransitionTrigger,
): SubscriptionStatus | null {
  return ALLOWED[current][trigger] ?? null;
}