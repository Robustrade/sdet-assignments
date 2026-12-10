# Subscription & Billing Service: SDET Assignment

Automated, multi-layer validation of a Subscription & Billing Service (TypeScript, Vitest, Supertest).
Option 2 of the brief: a **minimal in-memory service fixture** + an **object-oriented test framework**.

## Run

```bash
npm install
npm test            # 125 tests, ~3 s
npm run typecheck   # tsc --noEmit
```

No database setup is needed: the store is in-memory and a **fresh instance is created per test**
(`TestEnvironment.create()`), so there is no seed/cleanup step and no stale data.

## Layout

```
src/                         System under test (small fixture)
  subscription.ts            State machine: transition table + Subscription entity (status is private)
  paymentProvider.ts         PaymentProvider interface (the seam) + ProviderTimeoutError
  billingService.ts          Business logic; one funnel (settle) for every payment result; refund outbox + reconcile
  store.ts                   Repositories (subscriptions, invoices, webhook_events, audit log, idempotency keys) + Store.transaction() unit of work
  app.ts                     Express routes
tests/framework/             Reusable OO test framework
  TestEnvironment.ts         Factory/fixture: isolated world per test
  ApiClient.ts               Typed HTTP client (no URLs/supertest in specs)
  MockPaymentProvider.ts     Test double: scripted success/decline/timeout + call log
  WebhookSimulator.ts        Signed / unsigned / forged / tampered deliveries
  builders.ts                SubscriptionRequestBuilder, WebhookEventBuilder
  BillingDb.ts               Read-only repository facade for assertions
  InvariantChecker.ts        Business invariants asserted after every step
tests/*.spec.ts              Scenarios grouped by intent
docs/STRATEGY.md             Test strategy (written first)
docs/PR_DESCRIPTION.md       PR description draft
```

## Spec files

| File | Level |
|---|---|
| `stateMachine.spec.ts` | Unit: full 4x4 status x trigger matrix (9 valid, 7 invalid) |
| `api.spec.ts` | API contract, validation, webhook request handling (signature, malformed) |
| `lifecycle.spec.ts` | Every transition via provider, API and webhooks; invalid transitions; plan rules |
| `webhookIdempotency.spec.ts` | Duplicates, replay, out-of-order, parallel delivery (bonus) |
| `providerInteraction.spec.ts` | Call count/arguments, no-call cases, success/decline/timeout, races (bonus) |
| `idempotencyKey.spec.ts` | Duplicate `POST /subscriptions` (same key/body, different body, parallel, failed attempt) |
| `transactions.spec.ts` | Injected DB failures mid-operation: rollback, redelivery, charged-but-not-persisted |
| `refunds.spec.ts` | Refund webhooks, auto-refund after cancel-race/timeout, reconcile |
| `e2e.spec.ts` | Full journeys with invariants after every step |
