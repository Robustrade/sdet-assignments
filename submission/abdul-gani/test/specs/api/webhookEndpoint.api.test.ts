import { expectNoSideEffects } from '../../framework/assertions/expectations';
import { aSubscriptionRequest } from '../../framework/builders/SubscriptionRequestBuilder';
import { aWebhookEvent } from '../../framework/builders/WebhookEventBuilder';
import { useTestEnvironment } from '../../framework/TestEnvironment';

/**
 * Request handling of POST /webhooks/payment-provider: signature and payload checks.
 * (What a valid event DOES to a subscription is covered in specs/webhooks.)
 */
describe('Webhook endpoint', () => {
  const env = useTestEnvironment();

  /** An event for a real, open invoice: a basic trial whose first charge timed out. */
  async function pendingInvoice() {
    env().seedCustomer();
    const sub = await env().api.createSubscription(aSubscriptionRequest().onPlan('basic').build());
    env().provider.willTimeout();
    await env().advanceDaysAndBill(14);
    const [invoice] = env().inspector.invoices(sub.body.id);
    return invoice!;
  }

  it('a correctly signed, valid event -> 200 and is recorded once', async () => {
    const event = aWebhookEvent().succeeded().forInvoice(await pendingInvoice()).build();

    const res = await env().webhooks.deliver(event);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ event_id: event.event_id, result: 'applied', detail: null });
    expect(env().inspector.webhookEvents(event.event_id)).toEqual([
      expect.objectContaining({ result: 'applied', type: 'payment.succeeded', amount: event.amount }),
    ]);
  });

  describe('forged or missing signatures -> 401, nothing stored, nothing changed', () => {
    it('no X-Provider-Signature header', async () => {
      const event = aWebhookEvent().succeeded().forInvoice(await pendingInvoice()).build();
      const res = await expectNoSideEffects(env(), () => env().webhooks.deliverUnsigned(event));
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('invalid_signature');
    });

    it('signed with the wrong secret', async () => {
      const event = aWebhookEvent().succeeded().forInvoice(await pendingInvoice()).build();
      const res = await expectNoSideEffects(env(), () => env().webhooks.deliverSignedWith(event, 'attacker-secret'));
      expect(res.status).toBe(401);
    });

    it('body changed after signing (amount raised in transit)', async () => {
      const event = aWebhookEvent().succeeded().forInvoice(await pendingInvoice()).build();
      const res = await expectNoSideEffects(env(), () =>
        env().webhooks.deliverTampered(event, (e) => ({ ...e, amount: e.amount * 10 })),
      );
      expect(res.status).toBe(401);
    });
  });

  describe('signed but malformed payloads -> 400, nothing stored', () => {
    it('body is not JSON', async () => {
      const res = await expectNoSideEffects(env(), () => env().webhooks.deliverRawSigned('{"event_id": "evt_1",'));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('malformed_payload');
    });

    it.each([
      ['missing event_id', { event_id: undefined }, 'event_id is required and must be a non-empty string'],
      ['unknown event type', { type: 'payment.chargeback' }, 'type must be one of payment.succeeded, payment.failed, payment.refunded'],
      ['amount as a string', { amount: '999' }, 'amount must be a positive integer (minor units)'],
      ['negative amount', { amount: -999 }, 'amount must be a positive integer (minor units)'],
      ['missing invoice_id', { invoice_id: undefined }, 'invoice_id is required and must be a non-empty string'],
    ])('%s', async (_name, change, message) => {
      const body = JSON.stringify({ ...aWebhookEvent().build(), ...change });
      const res = await expectNoSideEffects(env(), () => env().webhooks.deliverRawSigned(body));
      expect(res.status).toBe(400);
      expect(res.body.error.details).toContain(message);
    });

    it('a JSON array instead of an object', async () => {
      const res = await expectNoSideEffects(env(), () => env().webhooks.deliverRawSigned('[]'));
      expect(res.status).toBe(400);
    });
  });

  describe('well-formed but inconsistent events -> 200 "rejected" (recorded, no state change)', () => {
    it('invoice that does not exist', async () => {
      const event = aWebhookEvent().succeeded().forInvoice({ id: 'inv_nope', subscription_id: 'sub_nope', amount: 999, currency: 'USD' }).build();
      const res = await env().webhooks.deliver(event);
      expect(res.status).toBe(200);
      expect(res.body.result).toBe('rejected');
      expect(env().inspector.webhookEvents(event.event_id)[0]).toMatchObject({ result: 'rejected' });
    });

    it('amount differs from the invoice', async () => {
      const invoice = await pendingInvoice();
      const event = aWebhookEvent().succeeded().forInvoice(invoice).withAmount(1).build();

      const res = await env().webhooks.deliver(event);

      expect(res.body).toMatchObject({ result: 'rejected', detail: expect.stringContaining('amount mismatch') });
      expect(env().inspector.invoices()[0]!.status).toBe('open');
      expect(env().inspector.subscription(invoice.subscription_id)!.status).toBe('trialing');
    });
  });
});
