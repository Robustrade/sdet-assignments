import { findInvariantViolations } from '../../framework/assertions/invariants';
import { TestEnvironment } from '../../framework/TestEnvironment';

/**
 * Tests for the tests. Every other spec relies on assertInvariants() after each test,
 * so each rule must be proven to FAIL on bad data, or a broken check would pass silently.
 *
 * Each case builds a valid state through the API, confirms it is clean, then corrupts it
 * with raw SQL (the only place tests write to tables directly, on purpose).
 * These tests do not use useTestEnvironment(), because the data is invalid by design.
 */
describe('Invariant checks catch corrupted data', () => {
  let env: TestEnvironment;

  beforeEach(() => {
    env = TestEnvironment.create();
  });
  afterEach(() => env.db.close());

  const violations = () => findInvariantViolations({ inspector: env.inspector, provider: env.provider, api: env.api });

  async function expectCaught(rule: string, corrupt: () => void | Promise<void>) {
    expect(await violations()).toEqual([]); // valid before
    await corrupt();
    const found = await violations();
    expect(found.some((v) => v.startsWith(`[${rule}`))).toBe(true);
  }

  it('[1] active without a successful payment', async () => {
    const sub = await env.given.activePro();
    await expectCaught('1', () => {
      env.db.prepare(`UPDATE payments SET status = 'failed' WHERE subscription_id = ?`).run(sub.id);
    });
  });

  it('[2] a canceled subscription that moved again', async () => {
    const sub = await env.given.trialingBasic();
    await env.api.cancelSubscription(sub.id);
    await expectCaught('2', () => {
      env.db.prepare(`UPDATE subscriptions SET status = 'trialing' WHERE id = ?`).run(sub.id);
      env.db
        .prepare(`INSERT INTO audit_log (subscription_id, from_status, to_status, event, source, created_at) VALUES (?, 'canceled', 'trialing', 'X', 'api', ?)`)
        .run(sub.id, new Date().toISOString());
    });
  });

  it('[2] a canceled subscription that is still scheduled for billing', async () => {
    const sub = await env.given.trialingBasic();
    await env.api.cancelSubscription(sub.id);
    await expectCaught('2', () => {
      env.db.prepare(`UPDATE subscriptions SET next_charge_at = ? WHERE id = ?`).run(new Date().toISOString(), sub.id);
    });
  });

  it('[3] a duplicate side effect (notification sent twice)', async () => {
    const sub = await env.given.activePro();
    await expectCaught('3', () => {
      env.db
        .prepare(`INSERT INTO notifications (subscription_id, kind, reference, created_at) SELECT subscription_id, kind, reference, created_at FROM notifications WHERE subscription_id = ?`)
        .run(sub.id);
    });
  });

  it('[4] the provider charged the same invoice twice', async () => {
    await env.given.activePro();
    const [call] = env.provider.calls;
    await expectCaught('4', async () => {
      await env.provider.charge({ ...call!, idempotencyKey: 'pay_rogue' });
    });
  });

  it('[5] the API shows something different from the database', async () => {
    await env.given.trialingBasic();
    await expectCaught('5', () => {
      const real = env.api.getSubscription.bind(env.api);
      jest.spyOn(env.api, 'getSubscription').mockImplementation(async (id) => {
        const res = await real(id);
        return { ...res, body: { ...res.body, status: 'active' } };
      });
    });
  });

  it('[6] an invoice amount that does not follow the plan price', async () => {
    const sub = await env.given.activePro();
    await expectCaught('6', () => {
      env.db.prepare(`UPDATE invoices SET amount = 1 WHERE subscription_id = ?`).run(sub.id);
      env.db.prepare(`UPDATE payments SET amount = 1 WHERE subscription_id = ?`).run(sub.id);
    });
  });

  it('[7] a paid invoice without a successful payment', async () => {
    const sub = await env.given.pastDueBasic();
    await expectCaught('7', () => {
      env.db.prepare(`UPDATE invoices SET status = 'paid', paid_at = ? WHERE subscription_id = ?`).run(new Date().toISOString(), sub.id);
    });
  });

  it('[8] a status change with no audit row', async () => {
    const sub = await env.given.activeBasic();
    await expectCaught('8', () => {
      env.db.prepare(`DELETE FROM audit_log WHERE subscription_id = ? AND event = 'FIRST_CHARGE_SUCCEEDED'`).run(sub.id);
    });
  });
});
