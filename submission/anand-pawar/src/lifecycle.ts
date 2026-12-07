import { SubscriptionStatus } from "./domain.js";

export type LifecycleTrigger =
  | "cancel"
  | "trial_charge_succeeded"
  | "trial_charge_failed"
  | "recurring_charge_failed"
  | "retry_succeeded"
  | "retries_exhausted"
  | "payment_succeeded"
  | "payment_failed"
  | "payment_refunded";

const transitions: Record<SubscriptionStatus, Partial<Record<LifecycleTrigger, SubscriptionStatus>>> = {
  trialing: {
    cancel: "canceled",
    trial_charge_succeeded: "active",
    trial_charge_failed: "past_due",
    payment_succeeded: "active",
    payment_failed: "past_due",
    payment_refunded: "trialing"
  },
  active: {
    cancel: "canceled",
    recurring_charge_failed: "past_due",
    payment_succeeded: "active",
    payment_failed: "past_due",
    payment_refunded: "active"
  },
  past_due: {
    retry_succeeded: "active",
    payment_succeeded: "active",
    retries_exhausted: "canceled",
    payment_refunded: "past_due"
  },
  canceled: {
    cancel: "canceled",
    payment_refunded: "canceled"
  }
};

export function transition(current: SubscriptionStatus, trigger: LifecycleTrigger): SubscriptionStatus | undefined {
  return transitions[current][trigger];
}

export function canTransition(current: SubscriptionStatus, trigger: LifecycleTrigger): boolean {
  return transition(current, trigger) !== undefined;
}
