import { describe, it, expect } from 'vitest';
import {
  InvalidTransitionError,
  SUBSCRIPTION_STATUSES,
  SubscriptionStateMachine,
  TRIGGERS,
  type SubscriptionStatus,
  type Trigger,
} from '../../src/stateMachine';
import { sign, verifySignature } from '../../src/signature';
import { useTestEnvironment } from '../framework/TestEnvironment';
import { webhook } from '../framework/builders';

/** The 7 transitions from the assignment's lifecycle diagram. */
const VALID: Array<[SubscriptionStatus, Trigger, SubscriptionStatus]> = [
  ['trialing', 'TRIAL_CHARGE_SUCCEEDED', 'active'],
  ['trialing', 'TRIAL_CHARGE_FAILED', 'past_due'],
  ['active', 'RECURRING_CHARGE_FAILED', 'past_due'],
  ['past_due', 'RETRY_SUCCEEDED', 'active'],
  ['past_due', 'RETRIES_EXHAUSTED', 'canceled'],
  ['active', 'CANCEL', 'canceled'],
  ['trialing', 'CANCEL', 'canceled'],
];

describe('SubscriptionStateMachine (unit)', () => {
  it.each(VALID)('valid: %s --(%s)--> %s', (from, trigger, to) => {
    expect(SubscriptionStateMachine.next(from, trigger)).toBe(to);
  });

  it('the transition table contains exactly the 7 documented edges', () => {
    const actual = SubscriptionStateMachine.validTransitions().map((t) => [t.from, t.trigger, t.to]);
    expect(actual).toHaveLength(VALID.length);
    expect(actual).toEqual(expect.arrayContaining(VALID));
  });

  it('canceled is terminal: no trigger moves it anywhere', () => {
    for (const trigger of TRIGGERS) {
      expect(SubscriptionStateMachine.canTransition('canceled', trigger)).toBe(false);
      expect(() => SubscriptionStateMachine.next('canceled', trigger)).toThrow(InvalidTransitionError);
    }
  });

  it('active cannot return to trialing; past_due cannot be canceled by API cancel', () => {
    expect(() => SubscriptionStateMachine.next('active', 'TRIAL_CHARGE_SUCCEEDED')).toThrow(InvalidTransitionError);
    expect(() => SubscriptionStateMachine.next('past_due', 'CANCEL')).toThrow(InvalidTransitionError);
  });

  it('every (status, trigger) pair not in the table is rejected', () => {
    const validKeys = new Set(VALID.map(([f, t]) => `${f}:${t}`));
    for (const from of SUBSCRIPTION_STATUSES) {
      for (const trigger of TRIGGERS) {
        if (validKeys.has(`${from}:${trigger}`)) continue;
        expect(SubscriptionStateMachine.canTransition(from, trigger), `${from}:${trigger}`).toBe(false);
      }
    }
  });
});

describe('webhook signature helper (unit)', () => {
  const secret = 's3cret';
  const body = '{"event_id":"evt_1"}';

  it('accepts a signature computed over the exact raw body', () => {
    expect(verifySignature(body, sign(body, secret), secret)).toBe(true);
  });

  it('rejects missing, wrong-secret and tampered signatures', () => {
    expect(verifySignature(body, undefined, secret)).toBe(false);
    expect(verifySignature(body, sign(body, 'other'), secret)).toBe(false);
    expect(verifySignature(body + ' ', sign(body, secret), secret)).toBe(false);
  });
});

/** Sanity checks on the framework itself, so a green suite means something. */
describe('test framework (sanity)', () => {
  const env = useTestEnvironment();

  it('each test gets an isolated, seeded database', () => {
    expect(env().repos.subscriptionCount()).toBe(0);
    expect(env().db.prepare('SELECT COUNT(*) AS n FROM customers').get()).toEqual({ n: 1 });
    expect(env().db.prepare('SELECT COUNT(*) AS n FROM plans').get()).toEqual({ n: 2 });
  });

  it('mock provider records calls with arguments and supports decline / timeout outcomes', async () => {
    const request = {
      customerId: 'cust_001',
      paymentMethodId: 'pm_test_visa_4242',
      amountCents: 4900,
      currency: 'USD',
      idempotencyKey: 'k1',
    };
    env().provider.sequence({ kind: 'decline', reason: 'insufficient_funds' }, { kind: 'timeout' });

    await expect(env().provider.charge(request)).resolves.toEqual({ status: 'declined', reason: 'insufficient_funds' });
    await expect(env().provider.charge(request)).rejects.toThrow('timed out');
    await expect(env().provider.charge(request)).resolves.toMatchObject({ status: 'succeeded' });

    expect(env().provider.callCount()).toBe(3);
    expect(env().provider.lastCall()).toEqual(request);
  });

  it('webhook simulator produces valid, forged, tampered and unsigned requests', () => {
    const payload = webhook().succeeded().forSubscription('sub_1').build();
    const secret = 'whsec_test_secret';
    const header = 'X-Provider-Signature';

    const ok = env().webhooks.signed(payload);
    expect(verifySignature(ok.rawBody, ok.headers[header], secret)).toBe(true);

    const forged = env().webhooks.forged(payload);
    expect(verifySignature(forged.rawBody, forged.headers[header], secret)).toBe(false);

    const tampered = env().webhooks.tampered(payload, { amount: 1 });
    expect(verifySignature(tampered.rawBody, tampered.headers[header], secret)).toBe(false);

    expect(env().webhooks.unsigned(payload).headers[header]).toBeUndefined();
  });

  it('fake clock advances deterministically', () => {
    const start = env().clock.now().getTime();
    env().clock.advanceDays(14);
    expect(env().clock.now().getTime() - start).toBe(14 * 86_400_000);
  });
});
