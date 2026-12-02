import { describe, expect, it } from "vitest";
import { SubscriptionState } from "../../src/domain/SubscriptionState.js";

describe("Subscription state transition rules", () => {
  it.each([
    ["canceled", "active"],
    ["canceled", "past_due"],
    ["active", "trialing"],
    ["trialing", "trialing"],
  ] as const)("rejects %s -> %s", (current, next) => {
    expect(() => SubscriptionState.transition(current, next)).toThrow(
      `Invalid subscription transition: ${current} -> ${next}`
    );
  });

  it("does not allow a canceled subscription to transition again", () => {
    expect(SubscriptionState.canTransition("canceled", "active")).toBe(false);
    expect(SubscriptionState.canTransition("canceled", "past_due")).toBe(false);
    expect(SubscriptionState.canTransition("canceled", "trialing")).toBe(false);
  });
});
