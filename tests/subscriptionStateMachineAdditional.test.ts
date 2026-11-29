
import { SubscriptionStateMachine } from '../src/services/subscriptionStateMachine';

describe('Additional Subscription State Machine Tests', () => {
  test('should allow trialing to active transition', () => {
    expect(
      SubscriptionStateMachine.transition('trialing', 'active')
    ).toBe('active');
  });

  test('should allow trialing to past_due transition', () => {
    expect(
      SubscriptionStateMachine.transition('trialing', 'past_due')
    ).toBe('past_due');
  });

  test('should allow trialing to canceled transition', () => {
    expect(
      SubscriptionStateMachine.transition('trialing', 'canceled')
    ).toBe('canceled');
  });

  test('should allow active to past_due transition', () => {
    expect(
      SubscriptionStateMachine.transition('active', 'past_due')
    ).toBe('past_due');
  });

  test('should allow active to canceled transition', () => {
    expect(
      SubscriptionStateMachine.transition('active', 'canceled')
    ).toBe('canceled');
  });

  test('should allow past_due to active transition', () => {
    expect(
      SubscriptionStateMachine.transition('past_due', 'active')
    ).toBe('active');
  });

  test('should allow past_due to canceled transition', () => {
    expect(
      SubscriptionStateMachine.transition('past_due', 'canceled')
    ).toBe('canceled');
  });

  test('should reject canceled to active transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('canceled', 'active')
    ).toThrow();
  });

  test('should reject canceled to trialing transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('canceled', 'trialing')
    ).toThrow();
  });

  test('should reject active to trialing transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('active', 'trialing')
    ).toThrow();
  });

  test('should reject past_due to trialing transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('past_due', 'trialing')
    ).toThrow();
  });

  test('should reject trialing to trialing transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('trialing', 'trialing')
    ).toThrow();
  });

  test('should reject active to active transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('active', 'active')
    ).toThrow();
  });

  test('should reject canceled to past_due transition', () => {
    expect(() =>
      SubscriptionStateMachine.transition('canceled', 'past_due')
    ).toThrow();
  });
});
