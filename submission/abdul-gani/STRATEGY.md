# Test Strategy: Subscription & Billing Service

> Written **before** the implementation (documentation-first, as the assignment asks) and kept in sync
> with the code since. How to run everything: [README.md](./README.md).

## 1. Goal

Prove that a subscription billing system **stays correct when things go wrong**: duplicate and
out-of-order webhooks, card declines, provider timeouts, forged signatures and illegal state changes.
Every important test checks three things together: **API response + persisted state + payment-provider calls**.

## 2. System under test: Option 3 (hybrid)

No service is provided, so I build a **minimal fixture** and test it from the outside.

| Part | Real or test double | Why |
|---|---|---|
| Express HTTP app | Real | The API contract is what we validate |
| SQLite (better-sqlite3, in-memory) | Real | Real SQL, transactions and UNIQUE constraints; queryable in tests |
| HMAC-SHA256 signature check | Real | Security logic must not be faked |
| Payment provider | **Mock** behind a `PaymentProvider` interface | No real money; lets tests script success / decline / timeout and record calls |
| Clock | **Fake** (injected) | Trial end and retries are triggered without waiting |
| Notifications (receipt / failure emails) | Real outbox table, no sending | A visible side effect to prove duplicates fire nothing twice |

### Billing trigger (assumption)
A real system runs billing on a scheduler. Here `BillingService.runDue()` (reading the injected clock) is the scheduler tick,
exposed as `POST /internal/billing/run` for end-to-end tests. It finds due work: ended trials,
due renewals and `past_due` retries.

## 3. Domain assumptions

| Plan | Price | Trial | At creation |
|---|---|---|---|
| basic | 999 (USD cents) / month | 14 days | starts `trialing`, provider **not** called |
| pro | 4900 (USD cents) / month | none | **charged immediately** |

- "Charged immediately" reuses the lifecycle instead of adding a new path: the subscription is created as
  `trialing` with a zero-length trial and billed in the same request, so it ends as `active`
  (charge ok) or `past_due` (declined). The audit log shows the transition.
- Plan rules (price, trial length, billing period) live in a **plan strategy object per plan**, not in `if (plan === 'pro')` branches.
- Amounts are integer minor units. Single currency (USD).
- Customers and payment methods are seeded reference data. A payment method is valid only if it exists **and** belongs to the customer.
- `past_due` is retried up to **3 times**, then → `canceled`.
- `payment.refunded` records a refund and a notification but **does not change state** (not in the lifecycle).
- **Plan changes:** listed under API level but not under core operations. Treated as **out of scope**
  (see §12) to keep depth over breadth.

## 4. API contracts

| Endpoint | Success | Errors |
|---|---|---|
| `POST /subscriptions` `{customer_id, plan, payment_method_id}` | `201` subscription body | `400` missing / malformed fields · `422` unknown plan, unknown customer, invalid payment method |
| `GET /subscriptions/:id` | `200` `{id, customer_id, plan, status, price, currency, trial_ends_at, current_period_end, created_at, updated_at}` | `404` |
| `POST /subscriptions/:id/cancel` | `200` with `status: canceled` | `404` · `409` already canceled |
| `POST /webhooks/payment-provider` | `200 {result: applied \| duplicate \| stale \| ignored \| rejected}` | `401` bad / missing signature · `400` malformed body |

Webhook body (as in the assignment): `{event_id, type, subscription_id, invoice_id, amount, currency}`,
signed over the **raw body** in `X-Provider-Signature`.

## 5. Lifecycle (state machine)

```
               charge ok                         retry ok
 trialing ──────────────▶ active ◀────────────────────── past_due
    │  └── first charge fails ─────────────────────────▶   │  ▲
    │                       │  recurring charge fails ─────┘  │
    │ API cancel            │ API cancel        retries exhausted
    └─────────────────▶ canceled ◀───────────────────────────┘   (terminal)
```

The 7 valid transitions live in **one explicit transition table**. Status changes only through
`SubscriptionRepository.applyTransition(id, event)`, which:
1. looks up `(currentState, event)` in the table and refuses anything not listed;
2. updates the row **and** writes an `audit_log` row **in one DB transaction**.

There is no other code path that writes `subscriptions.status`.
Invalid via API → `409`. Invalid via webhook → `200 {result: "ignored"}`, recorded, nothing changed.

## 6. Billing attempts, retries and partial failures

Each billing attempt:
1. inserts an `invoice` (`open`, period, amount from the plan strategy) and a `payment` (`pending`) in one transaction;
2. calls `provider.charge({ customerId, paymentMethodId, amount, currency, idempotencyKey: payment.id })`;
3. records the outcome:

| Provider result | payment | invoice | subscription |
|---|---|---|---|
| succeeded | `succeeded` | `paid` | → `active` |
| declined | `failed` (+ reason) | `open` | → `past_due` (or `canceled` after the 3rd failure) |
| **timeout** | stays `pending` | `open` | **unchanged** |

**A timeout is a partial failure.** We don't know if money moved, so the service never guesses:
- a later **webhook** for that invoice settles it, or
- the next run **retries with the same idempotency key**, so the provider can't charge twice.

## 7. Webhooks and idempotency

Processing order:
1. **Signature** wrong or missing → `401`, nothing stored.
2. **Malformed** body (bad JSON, missing fields, unknown type) → `400`, nothing stored.
3. **Duplicate**: `webhook_events.event_id` is **UNIQUE**. Insert first; on conflict →
   `200 {result: "duplicate"}` and no other change. Because the database enforces it, two copies
   processed at the same time still apply once.
4. **Stale / out of order**: the referenced invoice is already final (e.g. `payment.failed` after
   `payment.succeeded` for the same invoice) → `stale`, no change.
5. **Consistency**: subscription, invoice and amount/currency must match what we billed → otherwise `rejected`.
   An event for a canceled subscription → `ignored`.
6. Otherwise: update payment + invoice, apply the transition, write a notification, all **in one transaction**.

`payment.failed` for the **current open renewal invoice** is a genuine recurring failure
(`active → past_due`). The same event for an already paid invoice is stale.

## 8. Persistence: entities, invariants, data hygiene

Entities checked: `customers`, `payment_methods`, `subscriptions`, `invoices`, `payments`,
`webhook_events`, `audit_log`, `notifications`.

### Invariants: `assertInvariants()` runs after every test
1. No `active` subscription without at least one `succeeded` payment.
2. `canceled` is terminal: no audit row leaves `canceled`, and no invoice is created after cancel.
3. Duplicate webhooks never create duplicate invoices, payments, notifications or provider charges.
4. Provider: every call matches its payment (amount, customer, payment method, invoice, idempotency key);
   a key is only re-used to re-send a timed-out attempt, and **no invoice is ever charged twice**.
5. `GET /subscriptions/:id` equals the stored row.
6. Plan price and trial rules match between creation and every invoice.
7. No contradictory records: `active` with only failed payments, `paid` invoice without a succeeded payment, payment amount ≠ invoice amount.
8. Every status change has an `audit_log` row, and timestamps are ordered (created ≤ trial end ≤ period end).

A separate spec **corrupts data on purpose** to prove each invariant really fails when it should.

### Seeding, cleaning, no false positives
- A **fresh in-memory DB, fresh mock provider and fresh clock for every test**: no cleanup step, no order dependency.
- Seed data comes from builders with unique IDs.
- Assertions check **exact counts** ("exactly 1 payment"), not only "a row exists", so leftover or
  duplicate rows fail the test.
- DB reads go through a **read-only `DbInspector`**, never raw SQL inside test files.

## 9. Test layers and planned scenarios

| Category | Scenarios |
|---|---|
| API contract & validation | `201` shape per plan; `400` missing fields / malformed; `422` unknown plan, unknown customer, foreign payment method; `404`; cancel twice → `409`. Every rejection: **0 rows written, 0 provider calls** |
| State machine | All 7 transitions (unit + through API/webhook); invalid: `canceled → active` (stray `payment.succeeded`), cancel twice, late `payment.failed` after success |
| Database | rows match API at every step; one invoice + payment per attempt; duplicates recorded as no-ops |
| Provider mock | exactly once per attempt with exact amount, customer, payment method, idempotency key; never on rejected creation or replayed webhook; success / decline / timeout |
| Idempotency | same `event_id` twice → one transition, one payment update, one notification |
| End-to-end | basic: create → trial ends → paid → active → renewal fails → past_due → retry ok → active → cancel; pro: immediate charge; 3 failed retries → canceled; timeout → webhook settles it |
| Races (bonus) | same event 3× in parallel; `succeeded` and `failed` for one invoice in parallel; provider answer arriving after a webhook already settled the payment; crash mid-webhook then redelivery |

## 10. Design patterns (each tied to a problem)

| Pattern | Where | Problem it solves |
|---|---|---|
| State (explicit transition table) | `domain/subscriptionStateMachine.ts` | Status can't be set as a free string from many call sites |
| Strategy | `domain/plans/*` | Price / trial / billing rules per plan without scattered `if (plan)` branches |
| Dependency injection (provider seam) | `PaymentProvider` interface, injected into `createApp()` | Tests swap in `MockPaymentProvider`, no network, no monkey-patching |
| Builder | `test/framework/builders/*` | Customers, subscriptions and webhooks read as intent, with valid defaults |
| Repository | `SubscriptionRepository` (write path) and `DbInspector` (read-only test view) | One path for state changes + audit; no raw SQL in tests |

## 11. Test architecture

```
submission/abdul-gani/
  src/                         fixture (the service)
    domain/  payments/  persistence/  services/  http/
  test/
    framework/
      TestEnvironment.ts       fresh DB + clock + mock per test, seeds data, builds the app, runs invariants
      ApiClient.ts             typed HTTP client (Supertest inside)
      MockPaymentProvider.ts   scripted outcomes (succeed / decline / timeout / held), records calls
      WebhookSimulator.ts      signs / mis-signs / tampers / malforms payloads and posts them
      DbInspector.ts           read-only repository for assertions
      Scenarios.ts             reusable "given" steps, reached through the real API only
      assertions/              invariants, expectNoSideEffects
      builders/                CustomerBuilder, SubscriptionRequestBuilder, WebhookEventBuilder
    unit/                      state machine, plan strategies
    specs/                     api/, lifecycle/, webhooks/, provider/, e2e/, invariants/
  STRATEGY.md   README.md
```

A test reads like: *arrange with builders → act through `ApiClient` / `WebhookSimulator` →
assert through `DbInspector`, `MockPaymentProvider` and the invariants.*

## 12. Tooling, limitations and next steps

- TypeScript (strict), Jest + ts-jest, Supertest, better-sqlite3, ESLint.
  `npm ci && npm run lint && npm run typecheck && npm test`.
- **Out of scope:** plan changes / proration, tax, multi-currency, real provider, UI, performance.
- Concurrency is tested within one Node process; idempotency relies on the DB UNIQUE constraint,
  which would also hold with several processes on a shared database.
- The scheduler is replaced by an explicit `runDue()` call driven by a fake clock.
