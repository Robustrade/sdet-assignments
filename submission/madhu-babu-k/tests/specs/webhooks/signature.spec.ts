import { verifySignature } from '../../../src/webhooks/signature';
import { aSubscriptionRequest } from '../../support/builders/CreateSubscriptionBuilder';
import { aWebhook, type WebhookPayload } from '../../support/builders/WebhookEventBuilder';
import { createTestContext, type TestContext } from '../../support/context';
import { signatureFor } from '../../support/mocks/WebhookSimulator';

const SECRET = 'whsec_unit';
const BODY = '{"id":"evt_1"}';

describe('verifySignature (unit, A8)', () => {
  it('accepts the HMAC-SHA256 of the exact raw body', () => {
    expect(verifySignature(Buffer.from(BODY), signatureFor(BODY, SECRET), SECRET)).toBe(true);
  });

  it('rejects a missing or malformed header', () => {
    for (const header of [undefined, 'sha256=', signatureFor(BODY, SECRET).replace('sha256=', 'md5=')]) {
      expect(verifySignature(Buffer.from(BODY), header, SECRET)).toBe(false);
    }
  });

  it('is byte-exact: re-serialised JSON with different whitespace does not verify', () => {
    const pretty = JSON.stringify(JSON.parse(BODY), null, 2);
    expect(verifySignature(Buffer.from(pretty), signatureFor(BODY, SECRET), SECRET)).toBe(false);
  });
});

describe('POST /webhooks/payment-provider – request handling', () => {
  let ctx: TestContext;
  let invoiceId: string;
  let subId: string;
  beforeEach(async () => {
    ctx = createTestContext();
    const sub = await ctx.api.createOk(aSubscriptionRequest().build());
    subId = sub.id;
    invoiceId = sub.latestInvoice!.id;
  });

  /** A rejected webhook must leave no event row, no state change and no provider call. */
  function expectNoEffect(rowBefore: unknown, countsBefore: unknown) {
    expect(ctx.inspect.counts()).toEqual(countsBefore);
    expect(ctx.inspect.counts().webhookEvents).toBe(0);
    expect(ctx.inspect.subscription(subId)).toEqual(rowBefore);
    expect(ctx.provider.calls).toHaveLength(1);
  }

  const failedEvent = () => aWebhook().failed().forInvoice(invoiceId).build();

  it('accepts a correctly signed event, verified over the raw bytes exactly as sent', async () => {
    const res = await ctx.webhooks.send(JSON.stringify(failedEvent(), null, 4));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, outcome: expect.stringMatching(/^(applied|duplicate|stale|ignored)$/) });
  });

  describe('401 INVALID_SIGNATURE', () => {
    type Send = (t: TestContext, evt: WebhookPayload) => Promise<{ status: number; body: unknown }>;
    const cases: Array<[string, Send]> = [
      ['missing signature', (t, evt) => t.webhooks.sendUnsigned(evt)],
      ['forged with the wrong secret', (t, evt) => t.webhooks.sendWithWrongSecret(evt)],
      ['tampered body (amount changed after signing)', (t, evt) => t.webhooks.sendTampered(evt, { ...evt, data: { ...evt.data, amount: 1 } })],
    ];

    it.each(cases)('%s', async (_name, send) => {
      const rowBefore = ctx.inspect.subscription(subId);
      const countsBefore = ctx.inspect.counts();

      const res = await send(ctx, failedEvent());

      expect(res).toEqual({ status: 401, body: { error: { code: 'INVALID_SIGNATURE', message: expect.any(String) } } });
      expectNoEffect(rowBefore, countsBefore);
    });

    it('checks the signature before the payload: an unsigned malformed body is 401, not 400', async () => {
      const res = await ctx.webhooks.sendUnsigned('not json');

      expect(res.status).toBe(401);
    });
  });

  describe('400 for a correctly signed but invalid payload', () => {
    const valid = (): Record<string, unknown> => ({ ...failedEvent() });
    const withData = (patch: Record<string, unknown>) => {
      const evt = failedEvent();
      return { ...evt, data: { ...evt.data, ...patch } };
    };

    it.each([
      ['not JSON', 'INVALID_WEBHOOK_PAYLOAD', () => '{"id": '],
      ['id missing', 'INVALID_WEBHOOK_PAYLOAD', () => ({ ...valid(), id: undefined })],
      ['created_at not a date', 'INVALID_WEBHOOK_PAYLOAD', () => ({ ...valid(), created_at: 'yesterday' })],
      ['amount fractional', 'INVALID_WEBHOOK_PAYLOAD', () => withData({ amount: 9.99 })],
      ['unknown event type', 'UNKNOWN_EVENT_TYPE', () => ({ ...valid(), type: 'payment.disputed' })],
    ])('%s -> %s', async (_name, code, body) => {
      const rowBefore = ctx.inspect.subscription(subId);
      const countsBefore = ctx.inspect.counts();
      const b = body();

      const res = await ctx.webhooks.send(typeof b === 'string' ? b : JSON.stringify(b));

      expect(res).toEqual({ status: 400, body: { error: { code, message: expect.any(String) } } });
      expectNoEffect(rowBefore, countsBefore);
    });
  });
});
