# Test Strategy & Framework Design — Subscription & Billing Service

> **Status:** Written before implementation (documentation-first), then updated after the build.
> Every change from the approach PR is listed in **§16 Changes since the approach PR**.

---

## 1. Goal

Prove, with automation, that a **stateful, billed workflow** stays correct when it is driven from two directions at once:

- **synchronous API calls** (create, get, cancel), and
- **asynchronous, unreliable webhooks** from an external payment provider (duplicated, reordered, forged, malformed, late).

"Correct" means more than a 2xx: the **API response, the persisted rows, the provider calls and the audit trail must all tell the same story at every step** of the lifecycle — including after retries and partial failures.

---

## 2. System Under Test — Approach & Assumptions

**Option 3 — Hybrid.** No service is provided, so I build a *minimal* service fixture plus test doubles. The fixture exists only to give the tests something realistic to validate; the deliverable is the test framework.

| Component | Real or double | Why |
|---|---|---|
| HTTP layer (Express) | **Real** | Status codes, payload shape, raw-body signature checks only exist at the HTTP layer; Supertest drives it in-process with no network/ports. |
| Domain logic (state machine, plan policies, billing engine, webhook processor) | **Real** | This is the behaviour under test. |
| Persistence (SQLite via Node's built-in `node:sqlite`, in-memory) | **Real** | Real SQL schema, constraints and transactions, so persistence and rollback tests are meaningful — not a JS map that can't fail. |
| Payment provider (outbound charges) | **Test double** (`FakePaymentProvider` behind a `PaymentProvider` interface) | External, non-deterministic, costs money. Tests script its outcome: success / decline / timeout / "timeout but actually charged". |
| Payment provider (inbound webhooks) | **Simulated by the suite** (`WebhookSimulator` signs payloads with the shared HMAC secret) | Lets tests deliver duplicates, out-of-order, forged and malformed events on demand. |
| Clock | **Test double** (`FakeClock`) | Trial expiry, renewals and retry scheduling are time-driven; tests advance time explicitly instead of sleeping. |
| Billing scheduler (cron) | **Invoked directly by tests** (`billing.runDue(now)`) | Stands in for a periodic job; keeps tests deterministic. |

### Domain assumptions (documented, deliberately simple)

| Topic | Assumption |
|---|---|
| Plans | `basic`: 1900 cents/USD, **14-day trial**. `pro`: 4900 cents/USD, **no trial — charged at creation**. One plan = one place for price + trial rules (Strategy). |
| Immediate-charge plans | Modelled as a zero-length trial: the subscription is created `trialing` and the first charge runs in the same request, so `pro` uses the same `trialing → active / past_due` transitions as the diagram (no extra states invented). |
| Source of truth for a charge | The provider's **synchronous** charge result is applied when it is definitive (`succeeded` / `declined`). On **timeout** the attempt stays `pending`; the webhook later settles it. |
| Retries | After a failed charge the subscription is `past_due`; the scheduler retries up to **3 times** (fixed interval, e.g. every 3 days). The 3rd failed retry → `canceled`. |
| Idempotency key (outbound) | One key per **payment attempt** (`<invoice_id>:attempt-<n>`). Re-sending the *same* attempt (after a timeout) reuses the key; a new retry gets a new key. |
| `payment.refunded` | Marks the invoice `refunded` and writes an audit entry; it does **not** change subscription state (not in the lifecycle diagram). |
| Cancel from `past_due` | **Rejected (409)** — the diagram only allows cancel from `trialing`/`active`. Strict reading of "any transition not shown is invalid". |
| Webhook responses | Signature invalid → `401`; malformed body → `400`; everything authentic and well-formed → `200` with `status: processed | duplicate | ignored` (providers redeliver on non-2xx, so a stale/irrelevant event must still be acknowledged). |
| Notifications | Modelled as an outbox table (one row per customer-facing side effect) so "side effect fired exactly once" is assertable. |

---

## 3. Scope

**In scope**

- API contract & validation: create / get / cancel, webhook endpoint handling.
- Subscription lifecycle state machine: all 7 valid transitions, invalid transitions via API *and* webhook.
- Persistence: subscriptions, invoices, payment attempts, webhook events, audit log, notifications outbox.
- Provider interaction: call count, exact arguments, success / decline / timeout behaviour.
- Reliability: duplicate, out-of-order, forged, malformed webhooks; retries; partial failures; transactional rollback.
- End-to-end flows across API → service → DB → provider → webhook → DB.
- **Bonus (if time allows):** concurrent delivery of webhooks for the same subscription.

**Out of scope** (per Non-Goals)

UI, real provider integration, performance/load, proration, multi-currency, tax, dunning emails, reporting dashboards, auth on the public API.

---

## 4. Test Levels

| # | Level | What it proves | Driven through |
|---|---|---|---|
| L1 | **Unit — state machine & plan policy** | Transition table is complete and closed; plan rules are correct. Fast, exhaustive (every state × every event). | Domain classes directly |
| L2 | **API contract** | Status codes, response shape (schema-validated), validation errors, webhook signature / malformed handling. | Supertest via `SubscriptionApiClient` |
| L3 | **Workflow / state machine (integration)** | Each lifecycle transition happens from the right trigger (API, scheduler, webhook) and invalid ones don't. | API client + `WebhookSimulator` + `FakeClock` |
| L4 | **Persistence** | Rows match the API and the business rules at every step; no duplicate or contradictory rows. | Repositories (read side) |
| L5 | **Provider interaction** | Called exactly when a genuine billing attempt happens, with the right amount / customer / payment method / idempotency key. | `FakePaymentProvider` call log |
| L6 | **Reliability & E2E** | Duplicates, reordering, retries, partial failures, rollback; full journeys. | All of the above |

L1 is a small, fast safety net; **most of the value is in L3–L6**, which go through the real HTTP + DB stack.

---

## 5. Design Patterns — Where and Why

Only patterns that solve a concrete problem here. Each will be named in the final PR with file/class references.

| Pattern | Where | Problem it solves |
|---|---|---|
| **State (explicit transition table)** | `SubscriptionStateMachine` + `TRANSITIONS` table (fixture) | Status can only change through `machine.apply(state, event)`. There is no setter for `status` anywhere else, so an illegal transition is structurally unreachable, and the table itself is exhaustively testable. |
| **Strategy** | `PlanPolicy` (`BasicPlan`, `ProPlan`) via `PlanCatalog` (fixture) | Price, trial length and "charge now?" live in one object per plan instead of `if (plan === 'pro')` branches across creation and billing — and tests assert *the same policy* is used at both points (invariant INV-6). |
| **Adapter / DI seam** | `PaymentProvider` interface injected into `BillingEngine`; `FakePaymentProvider` in tests | Swap the real network client for a scriptable, recording double without touching service code. |
| **Builder** | `SubscriptionRequestBuilder`, `CustomerBuilder`, `WebhookEventBuilder` (tests) | Scenarios read as intent (`aWebhook().paymentFailed().for(sub).withEventId('evt_1').build()`); defaults live in one place; invalid variants (`.unsigned()`, `.withTamperedBody()`) are one call. |
| **Repository** | `SubscriptionRepository`, `InvoiceRepository`, `WebhookEventRepository`, `AuditRepository` (shared by fixture and assertions) | No raw SQL in tests; DB assertions read through the same typed access layer, so a schema change breaks in one place. |
| **Factory** | `TestContextFactory.create(options)` (tests) | Builds a fully-wired, isolated world per test — fresh DB, fresh fake provider, fake clock, app, API client, simulator, assertions — removing duplicated `beforeEach` wiring and making isolation the default. |

Not planned (to avoid over-claiming): Command, Observer, Unit of Work as a separate class — transactions are handled by a small `inTransaction()` helper (BEGIN / COMMIT / ROLLBACK).

---

## 6. API Contracts (fixture)

```text
POST /subscriptions
  body: { customer_id, plan, payment_method_id }
  201  { id, customer_id, plan, status, current_period_end, trial_end, created_at }
  400  { error: "validation_error", details: [...] }   missing/invalid fields
  404  { error: "customer_not_found" }                  unknown customer
  422  { error: "unknown_plan" | "invalid_payment_method" }

GET /subscriptions/:id
  200  { ...subscription, latest_invoice: { id, status, amount, currency } | null }
  404  { error: "subscription_not_found" }

POST /subscriptions/:id/cancel
  200  { ...subscription, status: "canceled", canceled_at }
  404  subscription_not_found
  409  { error: "invalid_transition", from, event }      already canceled / past_due

POST /webhooks/payment-provider
  header: X-Provider-Signature: hex(HMAC-SHA256(secret, rawBody))
  401  { error: "invalid_signature" }                    missing / wrong / body tampered
  400  { error: "malformed_payload" }                    invalid JSON / schema
  200  { status: "processed" | "duplicate" | "ignored", reason? }
```

Response bodies are validated against schemas (zod) in the API client layer, so every test implicitly checks payload shape.

---

## 7. Persistence Model & What Is Checked

| Table | Key columns | Checked for |
|---|---|---|
| `customers` / `payment_methods` | id, customer_id | Seed data for validation scenarios. |
| `subscriptions` | id, customer_id, plan, status, trial_end, current_period_end, canceled_at, version | Matches API response after every step; status only ever holds a value reachable via the transition table. |
| `invoices` | id, subscription_id, amount, currency, status (`pending/paid/failed/refunded`), period | Exactly one invoice per billing period; amount = plan price; status coherent with subscription. |
| `payment_attempts` | id, invoice_id, attempt_no, idempotency_key, outcome (`pending/succeeded/declined/timeout`), provider_charge_id | One row per genuine provider call; maps 1:1 to the fake provider's call log. |
| `webhook_events` | **event_id (PK)**, type, subscription_id, result (`processed/duplicate/ignored`), received_count | Idempotency: one row per event_id; duplicates counted, not re-applied. |
| `audit_events` | subscription_id, from_status, to_status, cause (api/scheduler/webhook + ref), at | Ordered, complete history; every status change has exactly one audit entry. |
| `notifications` | subscription_id, kind, dedupe_key (unique) | Side effects fire at most once. |

**Seeding & cleanup:** every test gets a brand-new in-memory database from `TestContextFactory`; seed customers/payment methods are inserted through builders. Nothing is shared between tests, so there is no cleanup step to forget.

**Avoiding false positives from stale data:**
- fresh DB per test (no leftovers by construction);
- assertions query by the **ID returned from the API in this test**, never "latest row";
- negative assertions ("no invoice was created") are paired with a positive control in the same suite so an always-empty query can't pass silently;
- counts are asserted exactly (`toHaveLength(1)`), not "at least one".

---

## 8. Invariants (asserted continuously, not just once)

A single `InvariantChecker.assertAll(subscriptionId)` runs **after every step** of workflow and E2E tests, so a violation is caught at the step that caused it.

| ID | Invariant |
|---|---|
| INV-1 | A subscription is never `active` without at least one `paid` invoice backed by a `succeeded` payment attempt. |
| INV-2 | A `canceled` subscription never changes status again (audit log has no entry after the cancel entry). |
| INV-3 | Duplicate webhook delivery never creates duplicate invoices, payment attempts, audit entries, notifications or provider calls. |
| INV-4 | Provider calls == `payment_attempts` rows (count and arguments); at most one call per genuine attempt. |
| INV-5 | `GET /subscriptions/:id` == `subscriptions` row (status, plan, dates). |
| INV-6 | Invoice amount == plan price used at creation; trial_end == created_at + plan trial. |
| INV-7 | Every status change has exactly one audit entry whose `to_status` equals the current status of the following step; audit chain is contiguous (`to` of n == `from` of n+1). |
| INV-8 | No contradictory records: e.g. `active` with only `failed` invoices; `past_due` with the latest invoice `paid`; `pending` attempt on a `paid` invoice. |

---

## 9. Webhook & Idempotency Strategy

**Handling order (inside the endpoint):**

1. Verify HMAC over the **raw** body (constant-time compare) → else `401`, nothing persisted.
2. Parse + schema-validate → else `400`, nothing persisted.
3. In **one DB transaction**: insert into `webhook_events` (event_id is PK) → if it already exists, bump `received_count`, return `duplicate`, no other effects.
4. Load subscription + invoice; ask the state machine whether this event is applicable in the current state.
   - Not applicable (e.g. `payment.succeeded` on `canceled`, `payment.failed` on an already `paid` invoice) → record result `ignored` + reason; no state change.
   - Applicable → update invoice/attempt, apply transition, write audit + notification.
5. Commit. If anything throws, the whole transaction (including the `webhook_events` row) rolls back, so the provider's redelivery is processed cleanly.

**How tests prove it:**

| Scenario | Assertion |
|---|---|
| Same `event_id` delivered 2× (and 5×) | 1 transition, 1 audit entry, 1 notification, invoice unchanged on replays, `received_count` = N, responses `processed` then `duplicate`, provider not called by replays. |
| Same payload, **different** `event_id` for an already-settled invoice | Ignored via state check (second line of defence beyond event-id dedupe). |
| `payment.failed` after `payment.succeeded` (same invoice) | Subscription stays `active`, invoice stays `paid`; event recorded as `ignored`. |
| `payment.succeeded` for a `canceled` subscription | Stays `canceled`; INV-2 holds. |
| Forged / missing / wrong-secret signature; body tampered after signing | `401`; zero rows in any table; no state change. |
| Malformed JSON / missing fields / unknown `type` / non-integer amount | `400`; zero side effects (unknown `type` is treated as malformed — decided during build). |
| Webhook for unknown subscription | `200 ignored`; recorded; nothing else written. |
| **Bonus:** two different webhooks for the same subscription sent concurrently (`Promise.all`) | Final state is one of the legal outcomes; invariants hold; no duplicate rows. |

---

## 10. Retries, Timeouts & Partial Failures

The billing engine writes **before** calling out and settles **after**, so there is always a durable record of an attempt:

```
tx1:  invoice(pending) + payment_attempt(pending, idempotency_key)   ← committed first
call: provider.charge({ amount, currency, customer, payment_method, idempotency_key })
tx2:  apply result → attempt outcome, invoice status, transition, audit, notification
```

| Scenario | Expected behaviour |
|---|---|
| Provider **declines** first charge | `trialing → past_due`; invoice `failed`; attempt `declined`; notification once. |
| Provider **times out** | Subscription unchanged; attempt `timeout`, invoice `pending`; **no** `active`. Later `payment.succeeded` webhook settles it → `active`, no second charge. |
| Timeout, then scheduler retries the **same attempt** | Provider called again with the **same** idempotency key (safe for the provider to dedupe). |
| Retry after decline succeeds | `past_due → active`; new attempt with new key; exactly one more provider call. |
| 3 retries all decline | `past_due → canceled`; 1 + 3 provider calls total; no further calls on later scheduler runs. |
| **Charge succeeds but tx2 fails** (fault injected into repository) | Subscription not `active`, attempt still `pending` (no lost record); the provider's `payment.succeeded` webhook reconciles → `active`; provider charged exactly once overall. |
| Failure during creation (validation, unknown customer, injected DB error) | No subscription/invoice rows, **zero** provider calls. |
| Webhook processing throws mid-way (fault injected) | Whole transaction rolled back, including the `webhook_events` row; redelivery then processes normally. |

Fault injection uses a small test-only `FaultInjector` seam on the repositories — explicitly a test double, documented as such.

---

## 11. Mock Payment Provider

```ts
interface PaymentProvider {
  charge(req: ChargeRequest): Promise<ChargeResult>;   // ChargeRequest: amount, currency, customer_id, payment_method_id, idempotency_key, invoice_id
}
```

`FakePaymentProvider` (test double):
- **scripted outcomes**: `.willSucceed()`, `.willDecline(reason)`, `.willTimeout()`, `.willTimeoutButCharge()`, or a queue for sequences (`decline, decline, succeed`);
- **records every call** (arguments + order) for assertions;
- built on `vi.fn()` so standard matchers also work.

Assertions are on **exact arguments**, never just "was called": amount, currency, customer, payment method and idempotency key are checked against the plan policy and the persisted attempt row (INV-4). Negative cases assert **zero calls** (rejected creation, replayed webhook, canceled subscription on a later scheduler run).

---

## 12. Test Framework Architecture

```
submission/satyabrata/
├─ docs/TEST_STRATEGY.md
├─ src/                              ← minimal service fixture (SUT)
│  ├─ app.ts                         Express app factory (dependencies injected)
│  ├─ domain/state-machine.ts        TRANSITIONS table + SubscriptionStateMachine   [State]
│  ├─ domain/plans.ts                PlanPolicy, BasicPlan, ProPlan, PlanCatalog    [Strategy]
│  ├─ billing/billing-engine.ts      charge / retry / settle (tx1 → call → tx2)
│  ├─ billing/payment-provider.ts    PaymentProvider interface                      [Adapter seam]
│  ├─ webhooks/webhook-processor.ts  signature → schema → dedupe → apply
│  ├─ persistence/db.ts, schema.ts   node:sqlite, schema with CHECK/UNIQUE constraints
│  ├─ persistence/repositories.ts    all SQL lives here — typed repositories         [Repository]
│  ├─ api/subscription-service.ts    create / get / cancel use cases
│  ├─ shared/faults.ts               named fault-injection points (test seam)
│  └─ composition.ts                 composition root (only place that picks implementations)
└─ tests/
   ├─ support/
   │  ├─ test-context-factory.ts     one isolated, wired world per test             [Factory]
   │  ├─ api-client.ts               typed Supertest wrapper + response schemas
   │  ├─ fake-payment-provider.ts    scripted, recording test double
   │  ├─ webhook-simulator.ts        signs / forges / tampers / replays payloads
   │  ├─ fake-clock.ts, fault-injector.ts
   │  ├─ journeys.ts                 "Given" steps that reach states via the public API only
   │  ├─ builders/                   subscription request, customer, webhook       [Builder]
   │  └─ assertions/                 PersistenceAssertions, ProviderAssertions, InvariantChecker
   └─ specs/
      ├─ unit/        state-machine.spec.ts, plans.spec.ts
      ├─ api/         subscriptions.api.spec.ts, webhook-endpoint.api.spec.ts
      ├─ lifecycle/   transitions.spec.ts, invalid-transitions.spec.ts
      ├─ persistence/ records.spec.ts
      ├─ provider/    provider-interaction.spec.ts
      ├─ reliability/ idempotency, out-of-order, retries, partial-failures, concurrency (bonus)
      └─ e2e/         journeys.spec.ts
```

**Rules that keep it maintainable**
- Specs talk only to `support/` — never to Express, SQL or `vi.fn()` directly.
- Assertion classes express business language (`expectSub(id).toBe('active').withPaidInvoice()`), so failures read as broken rules.
- Every valid transition is listed once in a table and driven via `it.each`, so the coverage matrix is the test file.
- Fixture code and test code are separate trees; nothing in `src/` knows it is being tested except the injected seams.

**Stack:** TypeScript (strict), Node 22.13+, Vitest, Supertest, Express, node:sqlite (built-in), zod, ESLint. Scripts: `npm test`, `npm run typecheck`, `npm run lint`, `npm run coverage`.

---

## 13. Coverage Matrix (requirement → where it is proven)

| Requirement | Spec(s) |
|---|---|
| A. Creation & activation | `api/subscriptions`, `lifecycle/transitions`, `provider/provider-interaction` |
| B. Validation failures | `api/subscriptions` (+ zero rows, zero provider calls) |
| C. Payment failure handling | `lifecycle/transitions`, `reliability/retries` |
| D. Webhook idempotency *(mandatory)* | `reliability/idempotency` |
| E. State-machine invariants *(mandatory)* | `unit/state-machine`, `lifecycle/*`, `reliability/out-of-order` |
| F. Mocked provider interaction | `provider/provider-interaction` |
| G. Persistence & auditability | `persistence/records` + `InvariantChecker` in every workflow test |
| Retries / partial failures (email focus) | `reliability/retries`, `reliability/partial-failures` |
| End-to-end flows | `e2e/journeys` |

**Valid transitions → trigger used in tests**

| Transition | Trigger |
|---|---|
| trialing → active | scheduler at trial end, provider success (basic); immediate charge success (pro) |
| trialing → past_due | trial-end charge declined |
| active → past_due | renewal charge declined (scheduler) and `payment.failed` webhook |
| past_due → active | scheduler retry success and `payment.succeeded` webhook |
| past_due → canceled | 3rd retry declined |
| active → canceled | `POST /cancel` |
| trialing → canceled | `POST /cancel` |

**Invalid transitions proven impossible (≥ 2 required; planned 5):** canceled → active (stray `payment.succeeded`), canceled → canceled (second cancel = 409), past_due → canceled via API (409), active → past_due via `payment.failed` for an already-paid invoice (out-of-order), trialing → active via a webhook for a different subscription's invoice.

---

## 14. Delivery Plan (Red → Blue → Green)

Each slice starts with a failing test, then the minimum fixture code, then refactor. Commit history will reflect this where practical.

1. **This PR** — strategy + skeleton.
2. State machine table + unit tests (L1).
3. Create/get/cancel API + persistence + builders + API client.
4. Billing engine + `FakePaymentProvider` + `FakeClock` → lifecycle transitions.
5. Webhook endpoint + simulator → signature, idempotency, out-of-order.
6. Retries + partial failures + `InvariantChecker` across all workflow tests.
7. E2E journeys, README run instructions from a clean clone, final PR description.
8. Bonus: concurrent webhook delivery.

---

## 15. Known Limitations & Trade-offs

- **In-process SQLite is synchronous**, so true parallel DB writes can't happen; the concurrency bonus tests interleaving at the request level, not database lock contention. A Postgres-backed run (e.g. Testcontainers) would be the next step.
- **The fixture is minimal by design.** Proration, plan changes mid-period, multi-currency and tax are out of scope.
- **Webhook signature** uses a single shared secret, no timestamp/replay window. A production check would add a tolerance window; noted as a gap.
- **Time** is fully simulated; no tests for clock skew between provider and service.
- **No contract testing against a real provider schema** (e.g. Pact); payload shapes are assumptions documented in §6.
- **Charge captured after cancellation is not refunded automatically.** The tests assert it (`partial-failures`, `concurrency`), and the next step would be a refund/reconciliation job.
- **A `pending` attempt (settle transaction failed) is only resolved by the webhook.** If the provider never sends one, a reconciliation job that polls the provider by idempotency key would be needed.
- **`payment.succeeded` after `payment.failed` for the same attempt** is ignored (`no_payment_in_flight`). A real provider contradicting itself needs manual review; this is not modelled.

---

## 16. Changes since the approach PR

Decisions made or corrected during Red → Blue → Green:

| # | Change | Why |
|---|---|---|
| 1 | Unknown webhook `type` → **400** (was "400 or ignored"). | Schema validation rejects it before any business logic; simplest rule to reason about. |
| 2 | Repositories in **one file** (`repositories.ts`) instead of one file each. | Keeps every SQL statement in one place; the classes are still separate. |
| 3 | `SubscriptionRepository.transition()` is the **only** writer of `status`; `updateSchedule()` cannot touch it. | Makes the "no ad-hoc status mutation" rule checkable by reading one file. |
| 4 | Added `FakePaymentProvider.whileNextChargeInFlight()`. | The first race test passed *without racing*: the scheduler finished before the cancel request started. The hook makes the interleaving deterministic. |
| 5 | Added `Journeys` ("Given" helpers) to the support layer. | Arranges states only through the public API, so tests never start from a state the system cannot reach. |
| 6 | The webhook path also checks **subscription ↔ invoice ownership and amount/currency**. | A correctly signed event for the wrong subscription must not move state (invalid-transition test #5). |
| 7 | A provider success that lands **after cancellation** is not applied. The attempt stays `pending` as a reconciliation flag. | Found by the race test. Money was captured for a voided invoice; this is documented as a known gap (needs auto-refund) and asserted explicitly rather than hidden. |
| 8 | Switched from `better-sqlite3` to Node's built-in **`node:sqlite`**. | `better-sqlite3` had no prebuilt binary for Node 26 and failed to compile on Windows. The built-in module needs no native build, so `npm ci` works on any OS. |

### Mutation check (do the tests actually catch bugs?)

Each bug below was planted in the fixture, the suite was run, and the change was reverted.

| Planted bug | Tests that failed |
|---|---|
| Webhook `event_id` dedupe removed | 5 |
| `canceled → active` added to the transition table | 3 |
| Billing ignores canceled subscriptions | 1 |
| Signature check always passes | 5 |
| Renewal priced at plan price + $1 | 9 |
| Webhook path ignores canceled status | 3 |
| Off-by-one in retry budget | 5 |
| Non-deterministic idempotency key | 4 |
| Cancel leaves open invoices | 3 |
| Creation fault raised after commit (non-atomic) | 1 |
| Scheduler re-charges unsettled `pending` attempts | 2 |

All 11 were caught.
