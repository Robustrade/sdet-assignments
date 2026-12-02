import type { SubscriptionStatus } from "../types/billing.types.js";

const TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  trialing: ["active", "past_due", "canceled"],
  active: ["past_due", "canceled"],
  past_due: ["active", "canceled"],
  canceled: [],
};

export class SubscriptionState {
  static canTransition(
    current: SubscriptionStatus,
    next: SubscriptionStatus
  ): boolean {
    return TRANSITIONS[current].includes(next);
  }

  static transition(
    current: SubscriptionStatus,
    next: SubscriptionStatus
  ): SubscriptionStatus {
    if (!this.canTransition(current, next)) {
      throw new Error(`Invalid subscription transition: ${current} -> ${next}`);
    }
    return next;
  }
}
