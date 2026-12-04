export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled';

const transitions: Record<SubscriptionStatus, SubscriptionStatus[]> = {
  trialing: ['active', 'past_due', 'canceled'],
  active: ['past_due', 'canceled'],
  past_due: ['active', 'canceled'],
  canceled: []
};

export function transitionSubscription(
  current: SubscriptionStatus,
  next: SubscriptionStatus
): SubscriptionStatus {
  if (!transitions[current].includes(next)) {
    throw new Error(`Invalid subscription transition: ${current} -> ${next}`);
  }

  return next;
}