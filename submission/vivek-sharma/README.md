# Subscription & Billing — SDET Submission (Vivek Sharma)

Object-oriented test framework + minimal service fixture for a Subscription & Billing Service.
Read [`docs/TEST_STRATEGY.md`](./docs/TEST_STRATEGY.md) first.

## Setup & Run

```bash
cd submission/vivek-sharma
npm ci                    # or: npm install
npm run lint
npm run build             # tsc --noEmit
npm test                  # vitest run
npm run validate-schema   # applies schema.sql to a fresh DB and checks tables/seed
```

Requires Node 20+. No external services: the DB is in-memory SQLite, created and seeded
per test by `TestEnvironment.create()` (plans seeded by `createDatabase()`, customers by `CustomerBuilder`).

## Layout

```text
src/                         minimal SUT fixture
  stateMachine.ts            transition table (State-machine pattern)
  ports.ts                   PaymentProvider / Clock / Notifier seams
  plans.ts                   plan rules (Strategy)
  signature.ts               HMAC verify
  store.ts                   persistence; the only writer of subscription status
  services.ts                SubscriptionService + WebhookService (business rules)
  app.ts                     createApp(deps) (Factory + DI) and routes
  db/                        schema.sql, connection
tests/framework/
  TestEnvironment.ts         isolation, useTestEnvironment() hook, scenario helpers
  ApiClient.ts               typed HTTP client
  doubles.ts                 MockPaymentProvider, FakeClock, SpyNotifier
  WebhookSimulator.ts        signed / forged / tampered / malformed requests
  builders.ts                Webhook / Subscription request / Customer builders
  repositories.ts            persistence access for assertions
  assertions.ts              Api / Provider / Db / Invariant assertions
tests/specs/
  unit.spec.ts                  state machine, signature, framework sanity
  api.spec.ts                   A, B, plan change
  lifecycle.int.spec.ts         E (7 valid + invalid transitions)
  webhook-delivery.spec.ts      request handling, D idempotency, ordering, bonus concurrency
  provider.spec.ts              C, F
  persistence-e2e.int.spec.ts   G, required invariants, end-to-end
```

## Workflow: Red → Blue → Green

Each slice followed: **Red** (failing spec against the 501 stub), **Blue** (minimum service code in `src/`),
**Green** (refactor into builders/assertions/scenario helpers with the suite green). The suite was also
mutation-checked (see `docs/TEST_STRATEGY.md`, limitations) to confirm the tests fail when behaviour breaks.

## Status

- [x] All mandatory categories: API, state machine (7 valid + invalid), database, provider mock (success/decline/timeout), idempotency, invariants, end-to-end
- [x] Bonus: concurrent webhook delivery
- [x] `npm run lint`, `npm run build`, `npm test`, `npm run validate-schema` pass
