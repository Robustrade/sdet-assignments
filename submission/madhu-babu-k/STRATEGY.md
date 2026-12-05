# Test Strategy – Subscription & Billing Service

Author: Madhu Babu K
Status: written before implementation (documentation-first, per the brief)

## 1. Goal and approach

The goal is to prove that a subscription's lifecycle, its billing records and its payment-provider interactions stay consistent under normal use, bad input, payment failures and unreliable webhook delivery.

There is no service under test in the repository, so this submission uses the **hybrid option**:

- A small TypeScript/Express service fixture with a real embedded database (better-sqlite3, in memory).
- A test double for the payment provider, injected through an interface.

The fixture is deliberately small. It exists to give the tests real behaviour to verify. It is not meant as a production service.

Work follows Red → Blue → Green: write a failing test, add the minimum support code to pass it, then refactor with the suite green.

## 2. Scope

**In scope**

- REST API: create, get and cancel a subscription, plus a trial-end billing run.
- Payment-provider webhooks: `payment.succeeded`, `payment.failed`, `payment.refunded`.
- Lifecycle state machine, plan price and trial rules.
- Persistence of subscriptions, invoices, payments, webhook events and a transition audit log.
- Payment-provider interaction: call count, arguments, success, decline and timeout.

**Out of scope** (non-goals in the brief)

- Frontend, real provider integration, performance testing, monitoring, reporting dashboards.
- Proration, multi-currency, tax, renewals beyond the first billing attempt, dunning and retries.
- Concurrent webhook processing is a bonus. Section 11 covers it.

## 3. Assumptions

| # | Assumption |
|---|---|
| A1 | Money is stored as integers in minor units, in a single currency (USD). |
| A2 | Plans are fixed in code. **basic**: 999, no trial. **pro**: 2999, 14-day trial. |
| A3 | Customers and their payment methods are seeded. The API does not create them. |
| A4 | A basic subscription is charged when it is created. A pro subscription is created as `trialing` with no charge, and is charged by the billing run once the trial has ended. |
| A5 | Each billing attempt creates one invoice. The provider is called once for it, with the invoice id as the idempotency key. There are no automatic retries. |
| A6 | Provider timeout: the outcome is unknown. The invoice stays `pending`, no failed payment is recorded, and the subscription moves to `past_due` because it has not been paid. A later webhook settles the invoice. |
| A7 | `payment.refunded` marks the payment and invoice as refunded but does not change the lifecycle state. A payment that succeeded still counts as "a successful payment" after a refund. |
| A8 | Webhooks are signed with HMAC-SHA256 over the raw request body using a shared secret. The header is `X-Signature: sha256=<hex>`. |
| A9 | Every webhook carries `created_at`. An event older than the last event applied to that subscription is stale: it is recorded, but it does not change state. |
| A10 | Time comes from an injected `Clock`, so trial expiry can be tested deterministically. |

## 4. Domain model

### 4.1 Plans

| Plan | Price (minor units) | Trial | Charged at |
|---|---|---|---|
| basic | 999 | 0 days | creation |
| pro | 2999 | 14 days | billing run after `trial_ends_at` |

### 4.2 Lifecycle transition table

The transition table is the single source of truth. Anything not listed in it is rejected.

| From | To | Trigger |
|---|---|---|
| *(new)* | trialing | create, plan with a trial |
| *(new)* | active | create, no trial, charge succeeded |
| *(new)* | past_due | create, no trial, charge declined or timed out |
| trialing | active | trial-end charge succeeded, or `payment.succeeded` |
| trialing | past_due | trial-end charge declined or timed out, or `payment.failed` |
| trialing | canceled | cancel |
| active | past_due | `payment.failed` (non-stale, for an unpaid invoice) |
| active | canceled | cancel |
| past_due | active | `payment.succeeded` |
| past_due | canceled | cancel |
| canceled | — | terminal; nothing is allowed out of it |

Status is not a field that code can set freely. The repository exposes `applyTransition(sub, event)`. That method asks the state machine for the next state, and the state machine throws `IllegalTransitionError` for anything outside the table. Every applied transition is written to `subscription_transitions` (the audit log) in the same database transaction.

## 5. API contracts

| Method and path | Success | Errors |
|---|---|---|
| `POST /subscriptions` `{customerId, planId, paymentMethodId}` | `201` with the subscription and its latest invoice | `400` `INVALID_REQUEST` (missing, empty or non-string fields; non-object body) or `MALFORMED_JSON` · `422` `UNKNOWN_PLAN`, `UNKNOWN_CUSTOMER`, `UNKNOWN_PAYMENT_METHOD`, `PAYMENT_METHOD_NOT_OWNED`. Shape (400) is checked before business rules (422); nothing is written and the provider is not called. |
| `GET /subscriptions/:id` | `200` | `404` `SUBSCRIPTION_NOT_FOUND` |
| `POST /subscriptions/:id/cancel` | `200` with status `canceled` and `canceledAt` | `404` `SUBSCRIPTION_NOT_FOUND` · `409` `ALREADY_CANCELED` (nothing changes) |
| `POST /internal/billing/run` | `200` `{attempted: n}`: bills each `trialing` subscription whose `trial_ends_at` ≤ now and that has no invoice yet. A pending invoice is written before the provider call, so a re-run or an overlapping run skips it. | — |
| `POST /webhooks/payment-provider` | `200` `{received: true, outcome}`, where outcome is `applied`, `duplicate`, `stale` or `ignored` | `401` `INVALID_SIGNATURE` (missing, malformed, wrong secret, or body changed after signing; checked first) · `400` `INVALID_WEBHOOK_PAYLOAD` or `UNKNOWN_EVENT_TYPE`. A rejected webhook writes no event row. |

Subscription response shape:

```json
{
  "id": "sub_…", "customerId": "cus_…", "planId": "basic",
  "status": "active", "trialEndsAt": null, "canceledAt": null,
  "latestInvoice": { "id": "inv_…", "amount": 999, "currency": "USD", "status": "paid" }
}
```

Error shape: `{ "error": { "code": "UNKNOWN_PLAN", "message": "…" } }`.

Webhook payload (signed over these exact bytes, see A8):

```json
{
  "id": "evt_…", "type": "payment.failed", "created_at": "2026-01-01T00:00:00.000Z",
  "data": { "invoice_id": "inv_…", "charge_id": "ch_…", "amount": 999, "failure_reason": "card_declined" }
}
```

`failure_reason` is present only on `payment.failed`. The subscription is found through `invoice_id`.

Event handling (each event in one transaction, event row first):

| Event | Applied when | Effect | Otherwise |
|---|---|---|---|
| `payment.succeeded` | invoice is `pending` or `failed` | invoice `paid`, succeeded payment row, subscription → `active` | `ignored` |
| `payment.failed` | invoice is `pending` | invoice `failed`, failed payment row with reason, subscription → `past_due` | `ignored` (a failure can't regress a settled invoice) |
| `payment.refunded` | invoice is `paid` and has a succeeded payment with that `charge_id` | payment and invoice `refunded`, lifecycle unchanged (A7) | `ignored` |

An unknown `invoice_id` is `ignored`. A repeated `event_id` is `duplicate` and changes nothing, even if the payload differs. An event whose `created_at` is older than the subscription's `last_event_at` is `stale` (instants are compared, not strings); applied events move `last_event_at` forward. A late event for a `canceled` subscription still updates the invoice and payment (the money moved) but never changes the status: canceled is terminal.

## 6. Persistence

| Table | Key columns | Integrity enforced by the DB |
|---|---|---|
| customers, payment_methods | seeded | FK from payment method to customer |
| subscriptions | status, plan_id, trial_ends_at, canceled_at, last_event_at | `CHECK(status IN …)` |
| invoices | subscription_id, amount, status (pending, paid, failed, refunded) | FK, `CHECK(amount > 0)` |
| payments | invoice_id, provider_charge_id, status (succeeded, failed, refunded), failure_reason | `UNIQUE(provider_charge_id)` |
| webhook_events | event_id **PK**, type, payload, outcome, received_at | PK is the deduplication guard |
| subscription_transitions | subscription_id, from_status, to_status, trigger, event_id, at (`from`/`to` are SQL keywords; a NULL `from_status` means "(new)") | the audit log, `CHECK` on both statuses |

Each webhook is processed in a single SQLite transaction: insert the `event_id` first, then apply side effects. If the insert hits the primary-key conflict, the event is a duplicate and nothing else runs. If any side effect fails, the whole transaction rolls back, including the event row, so a provider redelivery can still be processed.

Each test gets a fresh `:memory:` database built from `schema.sql` and seeded. That keeps tests isolated without any cleanup code.

## 7. Test levels and what is real or mocked

| Level | Covers | Real | Mocked |
|---|---|---|---|
| Unit | state machine table, plan rules, HMAC verify | everything (pure functions) | — |
| Component / API (main layer) | HTTP → service → DB, through Supertest in-process | Express app, services, SQLite, HMAC | payment provider (`vi.fn()` behind `PaymentProvider`) and clock |

There is no end-to-end level against a real provider, because the brief makes that a non-goal. The provider is the only external dependency, so it is the only thing that is mocked. The database is real so the persistence checks run actual SQL against actual constraints.

## 8. Design patterns, and the problem each one solves

| Pattern | Where | Problem it solves |
|---|---|---|
| State, as an explicit transition table | `src/domain/subscriptionStateMachine.ts` | Makes illegal transitions structurally unreachable. Valid and invalid transitions can be tested by iterating the table instead of being hand-listed. |
| Strategy / dependency-injection seam | `src/payment/PaymentProvider.ts`, `createApp(deps)` | Lets tests replace the provider and script success, decline and timeout without touching the network or the service code. |
| Builder | `tests/support/builders/*` | Scenarios state only what matters to them, e.g. `aWebhook().failed().forInvoice(id).olderThan(t).build()`, while defaults keep payloads valid. |
| Repository (the additional pattern) | `src/repositories/*` | Keeps SQL out of services and puts the transactional "transition + audit log + event" write in one place. |

The tests deliberately do **not** reuse the service's repositories for assertions. They use a separate read-only `DbInspector` with its own SQL, so a bug in a service repository can't confirm itself.

## 9. Test architecture

```
tests/support/
  context.ts            createTestContext(): fresh DB + seed + MockPaymentProvider + FakeClock + app + client
  clients/              SubscriptionApiClient – typed methods; Supertest stays hidden behind it
  mocks/                MockPaymentProvider – queue of outcomes (succeed | decline | timeout), records calls
                        WebhookSimulator – signs payloads correctly, with a wrong secret, or not at all
                        FakeClock – implements Clock; moves only via advance()/set()
  builders/             CustomerBuilder, CreateSubscriptionBuilder, WebhookEventBuilder
  assertions/           DbInspector + expectSubscriptionRow / expectInvoices / expectPayments
                        ProviderAssertions – call count and arguments
                        assertInvariants(ctx) – runs in afterEach for every spec
  setup.ts              Vitest setup file: afterEach runs assertInvariants on every context the test created
tests/specs/
  state-machine/  domain/  persistence/  support/  api/  billing/  webhooks/  invariants/
```

**Global invariants**, checked by `assertInvariants` after every test so that each scenario is also an invariant test:

1. No `active` subscription without at least one payment that succeeded (a later refund still counts, A7).
2. A `canceled` subscription has no transition out of it in the audit log.
3. `webhook_events.event_id` values are unique, and no `provider_charge_id` appears twice.
4. Provider calls equal the number of invoices that had a billing attempt. Each call's amount matches its invoice amount, which matches the plan price.
5. For every subscription, the API's `GET` result matches its database row.
6. No contradictions: an `active` subscription's latest invoice is never `failed` with no later success.
7. Every subscription's `status` equals the `to` of its last audit-log row.

Invariant 3 is also enforced by the schema, so it can't be broken from a test; the check guards against a schema change. Each of the others has a spec in `invariants/` that corrupts the data on purpose (with `createTestContext({ checkInvariants: false })`) and proves the check catches it.

## 10. Scenario coverage

| Mandatory scenario | Spec | What is proven beyond the status code |
|---|---|---|
| Creation and activation | `billing/creation.spec.ts` | Initial state per plan. Provider called once with amount, customer and payment method (basic) or not at all (pro). The database row, invoice and payment match the response. |
| Validation failures | `api/validation.spec.ts` | Unknown plan, unknown customer, missing or foreign payment method, cancel twice. **No rows written and zero provider calls.** |
| Payment failure | `billing/payment-failure.spec.ts` | Decline leads to `past_due`, a failed invoice and a failed payment row with a reason, and no succeeded payment. |
| Timeout | `billing/timeout.spec.ts` | Invoice `pending`, no failure payment, one provider call. A later `payment.succeeded` webhook settles it to `active`. |
| Webhook security | `webhooks/signature.spec.ts` | Missing, forged and tampered-body signatures get `401`, with no event row and no state change. A malformed payload gets `400`. |
| Webhook idempotency | `webhooks/idempotency.spec.ts` | The same `event_id` sent twice (and N times) gives one audit-log transition, one payment row and zero provider calls. The second response's outcome is `duplicate`. |
| State invariants | `state-machine/*.spec.ts`, `webhooks/ordering.spec.ts` | Every row of the table is exercised. Invalid: `canceled → active` through a late success, `canceled → canceled` (409), and every pair missing from the table is rejected at unit level. A stale `payment.failed` can't regress `active`. |
| Provider interaction | `billing/provider.spec.ts` | Exactly one call per billing attempt. Zero calls for rejected creation, replayed webhooks, or a second billing run on the same subscription. |
| Persistence coherence | covered by every spec through `assertInvariants` | The API result matches the database, and no contradictory invoice or payment state exists. |

Webhook request handling (signature and payload validation) is tested separately from webhook business logic (transitions and idempotency), as the PR template asks.

## 11. Reliability concerns

- **Duplicates**: the `event_id` primary key plus a single transaction (section 6).
- **Out of order**: `last_event_at` per subscription, plus invoice-level guards (a failure for an already-paid invoice is ignored).
- **Timeouts and declines**: scripted through the mock. The timeout case is modelled as an unknown outcome (A6).
- **Forged signatures**: constant-time comparison over the raw body. A JSON-reparsed body is never used for verification.
- **Concurrency (bonus, if time allows)**: fire the same event in parallel with `Promise.all` and assert the outcome is still a single transition. better-sqlite3 is synchronous, so this proves request-level safety, not true multi-process contention.

## 12. Limitations and tradeoffs

- The in-memory SQLite database and the in-process app make tests fast and isolated, but they don't exercise network, connection pooling or a production database engine.
- There is one billing attempt per subscription. Renewals, dunning and retry schedules are left out to keep the state machine provable.
- Creation calls the provider first and then writes the subscription, invoice and payment in one transaction. A rejected or failed request therefore leaves no partial rows, but a crash between a successful charge and the write would leave a charge with no local record. A real system would write a pending invoice first and reconcile.
- If a trial is canceled while its trial-end charge is in flight, the state machine refuses `canceled → active` and the run fails with a 500, leaving the invoice `pending` for reconciliation. The mock provider resolves immediately, so this interleaving is not exercised by the suite.
- Timeout handling is optimistic in the sense that it relies on the provider eventually sending a webhook. A real system would also poll or reconcile.
- The fixture's HTTP validation is hand-written, not schema-generated, to keep dependencies small.

## 13. How to run

See [README.md](README.md): Node 22.x, then `npm ci`, `npm test`, `npm run lint`, `npm run typecheck`.
