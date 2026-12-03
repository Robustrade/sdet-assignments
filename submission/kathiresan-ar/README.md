# Subscription & Billing – test suite

My submission for the SDET assignment. There's a small service fixture in `src/` and the
actual test framework + specs in `tests/`.

Strategy, assumptions and tradeoffs are in [docs/TEST_STRATEGY.md](docs/TEST_STRATEGY.md) –
I'd read that first.

## Requirements

- Node.js **22.13+** (I used 26). The database is the built-in `node:sqlite`, so there is
  nothing native to compile and no DB to install.

## Run it

```bash
npm ci
npm run build            # tsc --noEmit
npm test                 # all specs
npm run validate-schema  # schema checks only
```

## Persistence / seed data

- Every test creates its own in-memory SQLite DB (`createDatabase()` in
  `src/persistence/database.ts`). Schema is in `src/persistence/schema.ts`.
- Customers + payment methods are seeded per test with `CustomerBuilder`.
- Subscriptions are never inserted directly. `env.given.*` drives them into a state through
  the API and billing runs.
- Nothing to clean up – the DB is thrown away after each test.

## Layout

```
src/
  domain/        lifecycle transition table, plan strategies, types
  provider/      PaymentProvider interface (the seam)
  persistence/   schema, db helper, repositories
  service/       SubscriptionService, WebhookProcessor, BillingRules
  app/           express routes, signature check, composition root
tests/
  support/
    TestEnvironment.ts       fixture – wires everything per test
    SubscriptionApiClient.ts typed HTTP client
    FakePaymentProvider.ts   scriptable mock + call recording
    WebhookSimulator.ts      signs / forges / tampers webhook payloads
    BillingVerifier.ts       assertions + cross-table invariants
    SubscriptionScenarios.ts "given an active subscription…" helpers
    ManualClock.ts
    builders/                customer, subscription request, webhook event
  specs/
    unit/lifecycle-table.spec.ts
    api-contract.spec.ts
    lifecycle.spec.ts
    webhooks.spec.ts
    payment-provider.spec.ts
    persistence.spec.ts
    e2e.spec.ts
    schema.spec.ts
```

## What a test looks like

```ts
it('applies the transition exactly once', async () => {
  const { subscription, invoice } = await env.given.subscriptionAwaitingWebhook();
  const event = aPaymentSucceededEvent().forInvoice(invoice).build();

  await env.webhooks.deliver(event);
  const second = await env.webhooks.deliver(event);

  expect(second.body).toEqual({ result: 'duplicate' });
  await env.verify.subscriptionIs(subscription.id, 'active');
  expect(env.verify.auditTrail(subscription.id)).toEqual(['∅->trialing', 'trialing->active']);
});
```
