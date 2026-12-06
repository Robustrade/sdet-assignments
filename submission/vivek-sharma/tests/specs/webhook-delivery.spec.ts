import { describe, it, expect } from 'vitest';
import { webhook, type WebhookPayload } from '../framework/builders';
import { ApiAssertions, ProviderAssertions } from '../framework/assertions';
import { useTestEnvironment } from '../framework/TestEnvironment';

/** Webhook REQUEST handling, idempotency (D, mandatory), out-of-order delivery, and the concurrency bonus. */
describe('Webhook endpoint: request handling (signature / payload, separate from business logic)', () => {
  const env = useTestEnvironment();

  const expectNothingWritten = (subscriptionId: string, expectedStatus: 'trialing') => {
    expect(env().repos.webhookEvents(), 'no webhook_events rows').toHaveLength(0);
    env().dbAssert.expectNoInvoices();
    env().dbAssert.expectSubscriptionStatus(subscriptionId, expectedStatus);
    ProviderAssertions.expectNoCharges(env().provider);
    expect(env().notifier.count).toBe(0);
  };

  it('valid signature + valid payload -> 200', async () => {
    const id = await env().subscriptionIn('trialing');

    const res = await env().deliver(webhook().succeeded().forSubscription(id).build());

    ApiAssertions.expectStatus(res, 200);
    expect(res.body).toMatchObject({ status: 'processed' });
  });

  it('missing X-Provider-Signature -> 401, nothing written', async () => {
    const id = await env().subscriptionIn('trialing');

    const res = await env().api.deliverWebhook(env().webhooks.unsigned(webhook().succeeded().forSubscription(id).build()));

    ApiAssertions.expectStatus(res, 401);
    expect(res.body).toMatchObject({ error: 'invalid_signature' });
    expectNothingWritten(id, 'trialing');
  });

  it('forged signature (wrong secret) -> 401, nothing written', async () => {
    const id = await env().subscriptionIn('trialing');

    const res = await env().api.deliverWebhook(env().webhooks.forged(webhook().succeeded().forSubscription(id).build()));

    ApiAssertions.expectStatus(res, 401);
    expectNothingWritten(id, 'trialing');
  });

  it('tampered body (signature computed for the original body) -> 401, nothing written', async () => {
    const id = await env().subscriptionIn('trialing');
    const original = webhook().succeeded().forSubscription(id).build();

    const res = await env().api.deliverWebhook(env().webhooks.tampered(original, { amount: 1 }));

    ApiAssertions.expectStatus(res, 401);
    expectNothingWritten(id, 'trialing');
  });

  it('malformed JSON (validly signed) -> 400, nothing written', async () => {
    const id = await env().subscriptionIn('trialing');

    const res = await env().api.deliverWebhook(env().webhooks.malformed());

    ApiAssertions.expectStatus(res, 400);
    expect(res.body).toMatchObject({ error: 'malformed_payload' });
    expectNothingWritten(id, 'trialing');
  });

  it('empty body -> 401 (an empty body cannot carry a valid signature)', async () => {
    const id = await env().subscriptionIn('trialing');

    const res = await env().api.deliverWebhook({ rawBody: '', headers: { 'Content-Type': 'application/json' } });

    ApiAssertions.expectStatus(res, 401);
    expectNothingWritten(id, 'trialing');
  });

  describe('validly signed but structurally invalid payloads -> 400, nothing written', () => {
    const cases: Array<[string, (p: WebhookPayload) => unknown]> = [
      ['unknown event type', (p) => ({ ...p, type: 'payment.exploded' })],
      ['missing event_id', ({ event_id: _omit, ...rest }) => rest],
      ['missing subscription_id', ({ subscription_id: _omit, ...rest }) => rest],
      ['missing invoice_id', ({ invoice_id: _omit, ...rest }) => rest],
      ['non-integer amount', (p) => ({ ...p, amount: 'forty-nine' })],
      ['negative amount', (p) => ({ ...p, amount: -5 })],
      ['JSON that is not an object', () => ['not', 'an', 'object']],
    ];

    it.each(cases)('%s', async (_label, mutate) => {
      const id = await env().subscriptionIn('trialing');
      const payload = webhook().succeeded().forSubscription(id).build();

      const res = await env().api.deliverWebhook(env().webhooks.signed(mutate(payload) as WebhookPayload));

      ApiAssertions.expectStatus(res, 400);
      expect(res.body).toMatchObject({ error: 'invalid_payload' });
      expectNothingWritten(id, 'trialing');
    });
  });

  it('unknown subscription_id -> 404, no rows created', async () => {
    const res = await env().deliver(webhook().succeeded().forSubscription('sub_missing').build());

    ApiAssertions.expectStatus(res, 404);
    expect(env().repos.webhookEvents()).toHaveLength(0);
    env().dbAssert.expectNoInvoices();
    env().dbAssert.expectNoSubscriptions();
  });
});

describe('Webhook idempotency: duplicate delivery (same event_id)', () => {
  const env = useTestEnvironment();

  /** Creates a trialing subscription and delivers the SAME signed event `times` times. */
  async function deliverSameEvent(times: number) {
    const id = await env().subscriptionIn('trialing');
    const payload = webhook().succeeded().forSubscription(id).withEventId('evt_dup').build();
    const responses = [];
    for (let i = 0; i < times; i++) responses.push(await env().deliver(payload));
    return { id, payload, responses };
  }

  it('the transition happens exactly once', async () => {
    const { id } = await deliverSameEvent(2);

    env().dbAssert.expectSubscriptionStatus(id, 'active');
    env().dbAssert.expectAuditTransitions(id, [
      [null, 'trialing'],
      ['trialing', 'active'],
    ]);
    env().invariants.expectAll(id);
  });

  it('creates exactly one invoice/payment row (no duplicate)', async () => {
    const { id } = await deliverSameEvent(2);

    env().dbAssert.expectInvoiceCount(id, 1);
    expect(env().repos.invoicesFor(id)).toMatchObject([{ status: 'paid' }]);
  });

  it('records one "processed" and one "duplicate_noop" webhook_events row', async () => {
    await deliverSameEvent(2);

    env().dbAssert.expectWebhookProcessedOnce('evt_dup', 1);
  });

  it('fires the notification side effect exactly once', async () => {
    const { id } = await deliverSameEvent(2);

    const kinds = env().notifier.notifySpy.mock.calls.filter(([e]) => e.subscriptionId === id).map(([e]) => e.kind);
    expect(kinds).toEqual(['subscription.active']);
  });

  it('never calls the payment provider on replay', async () => {
    await deliverSameEvent(3);

    ProviderAssertions.expectNoCharges(env().provider);
  });

  it('answers both deliveries with 200 (idempotent response) and flags the replay', async () => {
    const { responses } = await deliverSameEvent(2);

    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(responses[0]?.body).toMatchObject({ status: 'processed' });
    expect(responses[1]?.body).toMatchObject({ status: 'duplicate' });
  });

  it('five redeliveries still yield one transition, one invoice and four no-ops', async () => {
    const { id } = await deliverSameEvent(5);

    env().dbAssert.expectInvoiceCount(id, 1);
    env().dbAssert.expectWebhookProcessedOnce('evt_dup', 4);
    env().invariants.expectAll(id);
  });

  it('a replayed payment.failed does not create a second failed invoice or a second transition', async () => {
    const id = await env().subscriptionIn('active');
    const failed = webhook().failed().forSubscription(id).withEventId('evt_fail_dup').build();

    await env().deliver(failed);
    await env().deliver(failed);

    env().dbAssert.expectSubscriptionStatus(id, 'past_due');
    expect(env().repos.invoicesFor(id).filter((i) => i.status === 'failed')).toHaveLength(1);
    env().dbAssert.expectWebhookProcessedOnce('evt_fail_dup', 1);
  });

  it('a replayed IGNORED event is still a no-op and is not re-processed', async () => {
    const id = await env().subscriptionIn('canceled');
    const stray = webhook().succeeded().forSubscription(id).withEventId('evt_stray_dup').build();

    await env().deliver(stray);
    await env().deliver(stray);

    expect(env().repos.webhookEvents('evt_stray_dup').map((e) => e.outcome)).toEqual([
      'ignored_invalid_transition',
      'duplicate_noop',
    ]);
    env().dbAssert.expectNoInvoices();
  });
});

describe('Webhook ordering: out-of-order delivery', () => {
  const env = useTestEnvironment();

  it('payment.failed after payment.succeeded (same invoice) does not regress active', async () => {
    const id = await env().subscriptionIn('trialing');
    await env().deliver(webhook().succeeded().forSubscription(id).withInvoice('inv_ooo').build());

    await env().deliver(webhook().failed().forSubscription(id).withInvoice('inv_ooo').build());

    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ id: 'inv_ooo', status: 'paid' }]);
    env().invariants.expectAll(id);
  });

  it('a stale event for an already-canceled subscription is ignored AND recorded', async () => {
    const id = await env().subscriptionIn('canceled');

    await env().deliver(webhook().failed().forSubscription(id).withEventId('evt_late').build());

    expect(env().repos.webhookEvents('evt_late')).toMatchObject([
      { outcome: 'ignored_invalid_transition', subscription_id: id },
    ]);
    env().dbAssert.expectSubscriptionStatus(id, 'canceled');
  });

  it('a refund that arrives BEFORE its payment is ignored, and the payment still works afterwards', async () => {
    const id = await env().subscriptionIn('trialing');

    const early = await env().deliver(webhook().refunded().forSubscription(id).withInvoice('inv_early').build());
    expect(early.body).toMatchObject({ status: 'ignored', reason: 'no_paid_invoice' });
    env().dbAssert.expectSubscriptionStatus(id, 'trialing');
    env().dbAssert.expectNoInvoices();

    await env().deliver(webhook().succeeded().forSubscription(id).withInvoice('inv_early').build());

    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ id: 'inv_early', status: 'paid' }]);
    env().invariants.expectAll(id);
  });

  it('a refund after payment marks the invoice refunded without changing subscription state', async () => {
    const id = await env().subscriptionIn('active');
    const [invoice] = env().repos.invoicesFor(id);

    await env().deliver(webhook().refunded().forSubscription(id).withInvoice(invoice!.id).build());

    expect(env().repos.invoicesFor(id)).toMatchObject([{ id: invoice!.id, status: 'refunded' }]);
    env().dbAssert.expectSubscriptionStatus(id, 'active');
    env().invariants.expectAll(id);
  });

  it('a late success for an invoice that already failed (retry) recovers past_due -> active', async () => {
    const id = await env().subscriptionIn('trialing');
    await env().deliver(webhook().failed().forSubscription(id).withInvoice('inv_retry').build());
    env().dbAssert.expectSubscriptionStatus(id, 'past_due');

    await env().deliver(webhook().succeeded().forSubscription(id).withInvoice('inv_retry').build());

    env().dbAssert.expectSubscriptionStatus(id, 'active');
    expect(env().repos.invoicesFor(id)).toMatchObject([{ id: 'inv_retry', status: 'paid' }]);
    env().invariants.expectAll(id);
  });
});

/**
 * BONUS: racing deliveries. Node + better-sqlite3 serialise the webhook handler, so this proves the
 * service's observable behaviour under parallel requests (see TEST_STRATEGY limitations).
 */
describe('BONUS: concurrent delivery', () => {
  const env = useTestEnvironment();

  it('parallel delivery of the same event_id -> one transition, one invoice', async () => {
    const id = await env().subscriptionIn('trialing');
    const payload = webhook().succeeded().forSubscription(id).withEventId('evt_race').build();

    const responses = await Promise.all(Array.from({ length: 5 }, () => env().deliver(payload)));

    expect(responses.every((r) => r.status === 200)).toBe(true);
    env().dbAssert.expectInvoiceCount(id, 1);
    env().dbAssert.expectWebhookProcessedOnce('evt_race', 4);
    env().dbAssert.expectSubscriptionStatus(id, 'active');
    env().invariants.expectAll(id);
  });

  it('parallel succeeded + failed for one subscription -> a single, consistent final state', async () => {
    const id = await env().subscriptionIn('trialing');

    await Promise.all([
      env().deliver(webhook().succeeded().forSubscription(id).build()),
      env().deliver(webhook().failed().forSubscription(id).build()),
    ]);

    // Either order is legal (active->past_due or past_due->active) but state must be coherent.
    expect(['active', 'past_due']).toContain(env().repos.subscription(id)?.status);
    env().dbAssert.expectInvoiceCount(id, 2);
    env().invariants.expectAll(id);
  });
});
