# Subscription & Billing Service: SDET Submission (Satyabrata Dash)

This is an object-oriented test framework that validates a stateful, billed subscription workflow at the API, state-machine, database and payment-provider levels. It covers duplicate, out-of-order, forged and concurrent webhooks, retries, and partial failures.

**Design & strategy:** [docs/TEST_STRATEGY.md](./docs/TEST_STRATEGY.md) was written before the code and updated after the build. §16 lists what changed.

## Quick start

Requires **Node.js 22.13 or newer** (verified on Node 22 and 26). There are no native addons, so there's nothing to compile.

```bash
cd submission/satyabrata
npm ci              # or: npm install
npm test            # 130 tests, ~2 s
npm run typecheck   # tsc --noEmit (strict)
npm run lint        # eslint
npm run coverage    # optional: v8 coverage report for src/
```

No database server, Docker, network or environment variables are needed. Each test creates its own in-memory SQLite database, so there's nothing to seed or clean up by hand.

Run one area: `npx vitest run tests/specs/reliability`.

## What is real and what is a test double

| Real (under test) | Test double / simulated |
|---|---|
| Express HTTP layer (driven in-process by Supertest) | Payment provider: `FakePaymentProvider` behind the `PaymentProvider` interface |
| State machine, plan policies, billing engine, webhook processor | Inbound webhooks: `WebhookSimulator` (signs with its own HMAC code) |
| SQLite schema, constraints and transactions (Node's built-in `node:sqlite`, in-memory) | Clock: `FakeClock`; the cron job is called directly with `runScheduler()` |
| | Partial failures: `ScriptedFaultInjector` at named points inside transactions |

## Layout

```
src/                     minimal service fixture (the system under test)
  domain/                state-machine.ts [State], plans.ts [Strategy]
  billing/               payment-provider.ts [Adapter seam], billing-engine.ts
  webhooks/              signature.ts, webhook-processor.ts
  persistence/           schema.ts, db.ts, repositories.ts [Repository]
  api/                   app.ts (HTTP adapter), subscription-service.ts
  composition.ts         composition root: the only place that picks implementations
tests/
  support/               the framework
    test-context.ts      [Factory] one isolated, fully wired world per test
    api-client.ts        typed Supertest wrapper; every response is schema-validated
    fake-payment-provider.ts, webhook-simulator.ts, fake-clock.ts, fault-injector.ts
    journeys.ts          "Given" steps that reach states only through the public API
    builders/            [Builder] customer, subscription request, webhook event
    assertions/          persistence, provider, and InvariantChecker (INV-1…8)
  specs/
    unit/  api/  lifecycle/  persistence/  provider/  reliability/  e2e/
```

Specs use only `tests/support`. They never touch Express, SQL or `vi.fn()` directly.

## How a test reads

```ts
it('payment.failed arriving AFTER payment.succeeded does not regress an active subscription', async () => {
  const ctx = world();
  const { sub } = await ctx.journeys.awaitingPaymentConfirmation();
  const invoice = sub.latest_invoice!;

  await ctx.webhooks.deliver(aWebhook().paymentSucceeded().forInvoice(invoice, sub.id).withEventId('evt_ok').build());
  const late = await ctx.webhooks.deliver(aWebhook().paymentFailed().forInvoice(invoice, sub.id).withEventId('evt_late_fail').build());

  expect(late.body).toEqual({ status: 'ignored', reason: 'invoice_already_paid' });
  expect(await ctx.api.getOk(sub.id)).toMatchObject({ status: 'active', latest_invoice: { status: 'paid' } });
  await ctx.invariants.assertAll(sub.id);   // API == DB, audit chain, provider calls, money, …
});
```

## Domain assumptions (summary)

| Topic | Rule |
|---|---|
| Plans | `basic`: $19, 14-day trial. `pro`: $49, no trial, charged in the creation request. |
| Retries | Up to 3 retries, 3 days apart. When the last one fails, the subscription is `canceled`. |
| Cancel | Allowed from `trialing` / `active` only. `past_due` → 409, already `canceled` → 409. |
| Refund | The invoice is marked `refunded` and audited. Lifecycle state doesn't change. |
| Webhooks | Bad signature → 401. Malformed → 400. Authentic → 200 `processed`, `duplicate` or `ignored` (with a reason). |

Full details are in [docs/TEST_STRATEGY.md](./docs/TEST_STRATEGY.md).

## Validation performed

- `npm test`: 14 files, 130 tests passing
- `npm run typecheck` and `npm run lint`: clean
- Clean install (`npm ci`) in a fresh copy: all green
- **Mutation check:** 11 bugs were planted in the fixture one at a time (dedupe removed, `canceled → active` allowed, signature bypass, wrong price, off-by-one retries, non-atomic create, …). Every one made at least one test fail. Details are in strategy §16.

**Note:** On some Node versions `node:sqlite` is flagged experimental. The test config hides that warning, and it is harmless anyway.
