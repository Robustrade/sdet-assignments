# Subscription & Billing Service: automated validation suite

A TypeScript test framework that validates a subscription billing service at four levels: **API, state
machine, database and payment-provider integration**. It focuses on what goes wrong in real billing:
duplicate and out-of-order webhooks, declines, provider timeouts, forged signatures and illegal state changes.

- **Design and test strategy:** [STRATEGY.md](./STRATEGY.md) (written first, before the implementation)
- **System under test:** a minimal service fixture in `src/` (Option 3, hybrid). Express + in-memory SQLite,
  with the payment provider behind an interface that the tests replace with a mock.

## Requirements

- Node.js **20 or newer** (`node -v`)
- npm (comes with Node)

No database server, Docker or network access is needed. SQLite runs in memory inside the test process.

## Run it

```bash
npm ci              # install exact versions from package-lock.json
npm run lint        # ESLint
npm run typecheck   # tsc --noEmit (strict mode)
npm test            # Jest: 109 tests
```

Run one area: `npx jest test/specs/webhooks` · verbose test names: `npx jest --verbose`.

## Persistence: setup, seeding, cleanup

- **Setup:** `createDatabase()` (`src/persistence/schema.ts`) builds a fresh in-memory SQLite database
  with the schema and its constraints (status `CHECK`s, one invoice per period, unique processed `event_id`).
- **Seeding:** each test seeds only the reference data it needs (customers and payment methods) through
  `TestEnvironment.seedCustomer()` and `CustomerBuilder`. Everything else (subscriptions, invoices, payments,
  webhook events) is created **through the API, the billing run and signed webhooks**, never by inserting rows.
- **Cleanup:** none needed. Every test gets its own database, fake clock and mock provider
  (`useTestEnvironment()`), so tests are independent and can run in any order (`npx jest --randomize`).
- **Stale data / false positives:** assertions use exact counts and exact rows ("exactly one payment,
  status succeeded"), and a fresh database per test means no leftover row can make a check pass by accident.

## What is real and what is mocked

| Component | In tests | Why |
|---|---|---|
| HTTP API (Express) | Real, in-process via Supertest | The contract is what we validate |
| Database (better-sqlite3, in memory) | Real | Real SQL, transactions and constraints |
| HMAC webhook signature | Real | Security logic must not be faked |
| Payment provider | **Mock** (`MockPaymentProvider`, a `jest.fn`) | Scripted success / decline / timeout; calls recorded for assertions |
| Clock | **Fake** (`FakeClock`) | Trial ends, renewals and retries without waiting |
| Billing scheduler | `POST /internal/billing/run` (test-only route) | The tick a real scheduler would call |

## Project structure

```
src/                                   the service fixture (system under test)
  domain/subscriptionStateMachine.ts   State pattern: the 7 transitions as one frozen table
  domain/plans.ts                      Strategy pattern: TrialPlan (basic) / ImmediateChargePlan (pro)
  payments/PaymentProvider.ts          the provider seam (interface, injected)
  persistence/                         schema + Repositories (the only code that writes tables)
  services/                            BillingService, SubscriptionService, WebhookService
  http/                                routes, request validation, HMAC signature check

test/
  framework/                           the object-oriented test framework
    TestEnvironment.ts                 fixtures: fresh DB, clock, mock and app per test; runs the invariants
    ApiClient.ts                       typed HTTP client (transport details stay here)
    MockPaymentProvider.ts             provider test double: scripted outcomes, recorded calls
    WebhookSimulator.ts                signs / mis-signs / tampers / malforms webhook deliveries
    DbInspector.ts                     read-only repository for assertions (refuses any write)
    Scenarios.ts                       reusable "given" steps that reach states through the real API
    builders/                          CustomerBuilder, SubscriptionRequestBuilder, WebhookEventBuilder
    assertions/invariants.ts           8 business invariants, checked after EVERY test
    assertions/expectations.ts         e.g. expectNoSideEffects(): no rows written, no provider call
  unit/                                state machine, plan rules, database schema (28 tests)
  specs/api/                           API contract and validation, webhook endpoint handling (32)
  specs/lifecycle/                     all 7 transitions via provider AND webhook; invalid transitions (16)
  specs/webhooks/                      idempotency, out-of-order, races, crash and redelivery (13)
  specs/provider/                      call count, arguments, decline, timeout (8)
  specs/e2e/                           multi-month customer journeys (3)
  specs/invariants/                    proves each invariant fails on corrupted data (9)
```

## Writing a new test

```ts
describe('my area', () => {
  const env = useTestEnvironment();               // fresh world per test + invariants afterwards

  it('reads as intent', async () => {
    const sub = await env().given.activePro();     // reach a state through the real API
    env().provider.willDecline('card_expired');    // script the provider
    await env().advanceDaysAndBill(30);            // a month passes, the billing tick runs

    expect((await env().api.getSubscription(sub.id)).body.status).toBe('past_due');
    expect(env().inspector.payments(sub.id).at(-1)).toMatchObject({ status: 'failed' });
    expect(env().provider.charge).toHaveBeenCalledTimes(2);
  });
});
```

## Known limitations

- Concurrency is tested **inside one Node process**: parallel requests interleave, but SQLite writes are
  serialized. Idempotency relies on a database `UNIQUE` index, which would also hold with several processes
  sharing one database, but that setup is not tested here.
- The billing scheduler is replaced by an explicit tick (`runDue()`); there is no background job.
- Out of scope by design: plan changes and proration, taxes, multi-currency, a real provider, UI, performance.
- A charge that times out and is then canceled before it settles is left as a pending payment on a void
  invoice. A real system would reconcile it with the provider; that reconciliation is not modelled.
- Versions are pinned through `package-lock.json` (TypeScript 6, Jest 30, better-sqlite3 13);
  `better-sqlite3` is a native module, so `npm ci` needs a supported Node version (20+).
