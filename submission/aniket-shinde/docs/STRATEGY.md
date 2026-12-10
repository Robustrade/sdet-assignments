# Test Strategy: Subscription & Billing Service

## 1. Assumptions about the system under test
- No service was provided, so I built a **minimal fixture** (Option 2). It is deliberately small; it exists so the tests have something real to exercise.
- Lifecycle exactly as in the brief. Every subscription is created `trialing`. A plan with `trialDays = 0` (basic) is charged immediately at creation, which makes it go `trialing -> active` or `trialing -> past_due` straight away.
- Additional transitions I made explicit (not in the diagram but needed): `active -> active` (renewal success) and `past_due -> past_due` (failed retry). `cancel` from `past_due` is **not** in the diagram, so it is rejected with 409.
- Retries: 3 failed charges while `past_due` => `canceled` (configurable, `maxRetries`).
- A billing scheduler is out of scope; `POST /internal/subscriptions/{id}/run-billing` stands in for it (trial end, renewal, dunning retry).
- Provider **timeout = outcome unknown**: invoice stays `pending`, subscription does not move, further billing is refused (409 `charge_in_flight`) until a webhook resolves it. This prevents double charging.
- A provider charge carries `idempotencyKey = invoice id`.

## 2. Scope and test levels
| Level | Where | What is proven |
|---|---|---|
| Unit (state machine) | `stateMachine.spec.ts` | Complete status x trigger matrix; canceled is terminal |
| API | `api.spec.ts` | Codes, payload shape, validation (400/404/422), webhook 401/400/404/409, nothing persisted/charged on rejection |
| Workflow | `lifecycle.spec.ts` | Each valid transition by provider, API and webhook; invalid ones impossible; plan price/trial consistent |
| Database | everywhere via `BillingDb` + `InvariantChecker` | Subscription, invoice, webhook event, audit log match API and rules |
| Provider mock | `providerInteraction.spec.ts` | Exactly-once per attempt, exact arguments, none when not needed, success/decline/timeout |
| Duplicate requests | `idempotencyKey.spec.ts` | `Idempotency-Key` on creation: replay, conflict, parallel, no key = no dedupe |
| Partial failure / atomicity | `transactions.spec.ts` | DB failure injected mid-operation: nothing half-applied, redelivery heals, no double charge |
| Refunds | `refunds.spec.ts` | Refund webhooks and automatic refund of money that moved after cancellation |
| End-to-end | `e2e.spec.ts` | Long journeys with invariants after every step |

Out of scope: UI, real provider, performance, proration/tax/multi-currency, a real DB engine.

## 3. Real vs mocked
| Real (in-process) | Test double | Why |
|---|---|---|
| Express app, HTTP via Supertest, service logic, repositories, HMAC verification | `MockPaymentProvider` (PaymentProvider) ; `WebhookSimulator` plays the provider calling us | The provider is the only external dependency. Everything else runs for real so tests exercise genuine request -> persistence paths. |

## 4. Design patterns (only those actually in the code)
- **State machine (transition table)** `src/subscription.ts`: `TRANSITIONS` is the only place lifecycle rules live; `Subscription.status` is private and changes only through `apply(trigger)`. Illegal transitions throw `InvalidTransitionError`.
- **Dependency injection / port** `PaymentProvider` interface: the service never builds a provider; tests inject the mock.
- **Unit of work with Memento rollback** `Store.transaction()` + `Subscription.snapshot/restore`: multi-row changes (invoice + subscription + audit + event record) commit together or are restored. This is what lets the tests inject a DB failure half-way and prove nothing leaks.
- **Repository** `src/store.ts` (+ read-only `BillingDb` facade in tests): no raw data access in specs.
- **Builder** `SubscriptionRequestBuilder`, `WebhookEventBuilder`: scenarios state only what matters.
- **Factory** `TestEnvironment.create()`: builds an isolated world (store, mock, clock, app, clients) per test.

## 5. Webhook / idempotency strategy
- Signature (HMAC-SHA256 over the **raw** body) is checked first; invalid => 401 and **nothing** is recorded, so a bad delivery cannot burn an `event_id`.
- `webhook_events` is keyed by `event_id`. Redelivery increments `deliveries` and is a strict no-op.
- A *different* `event_id` for the same invoice is handled at the invoice level: paid invoice + late `failed` => ignored (no regression); failed invoice + second `failed` => ignored (retry budget not burned twice).
- All payment results (provider response or webhook) go through a single `settle()` funnel, so rules cannot diverge by source.
- Events for a canceled subscription are recorded as `ignored` and create no invoice. The only exception is an invoice WE started that is still `pending`: a late success marks it `refund_due` (see refunds), a late failure marks it `failed`.
- The event record, invoice, subscription and audit writes happen in ONE transaction, so a crash never "consumes" an `event_id`; the provider's redelivery then succeeds.

## 5b. Transactions, retries and partial failures
- Provider charge is called OUTSIDE any transaction (it cannot be rolled back); its result is applied in a transaction afterwards. The provider reference is saved first, so if the DB write fails the invoice stays `pending` with a `providerRef`: further billing is refused (`charge_in_flight`) and the provider's webhook heals it. Result: no phantom state and no double charge.
- **Duplicate requests:** `POST /subscriptions` honours `Idempotency-Key` (same key+body replays the first response with `Idempotent-Replayed: true`; same key + different body = 422; failed attempts do not poison the key; parallel requests share one in-flight result). Without a key, requests are intentionally not deduplicated.
- **Refunds:** `refund_due` is committed first (outbox style), then the provider refund is called with `idempotencyKey = refund_<invoice>`. If that fails, `POST /internal/reconcile` retries safely.

## 6. Database entities and invariants
Entities: `subscriptions`, `invoices`, `webhook_events`, audit log. Seeding: per-test fresh store + customers `cust_001/002`; no shared state => no stale-data false positives.
`InvariantChecker.assertHolds(subId)` is called after each journey step:
1. API status == persisted status
2. `active` implies >= 1 paid/refunded invoice
3. No duplicate invoice ids; every provider charge key is unique and maps to an existing invoice (no double charge)
4. Audit log is a gap-free chain from `created` to the current status; nothing after `canceled`
5. Timestamps monotonic and coherent

## 7. Known limitations / risks
- In-memory store: atomicity is simulated by `Store.transaction()` (snapshot/rollback), not by a real database, so true DB isolation levels, deadlocks and lock contention are not exercised. Concurrency tests cover in-process async interleavings only.
- A payment webhook for an invoice id we never created, on a canceled subscription, is ignored and not refunded (we cannot know the provider charge belongs to us); in production this should raise an alert.
- A `payment.refunded` that arrives BEFORE its payment is ignored (would need event buffering).
- Plan changes (upgrade/downgrade, proration) are not implemented: the brief lists no endpoint or scenarios for them, so I kept the scope on the mandatory categories. Next step would be a `change-plan` operation with proration rules.
- Notifications/side-effect fan-out is not modelled.
- Signature has no timestamp/replay window.
- Tests and the fixture were written together; mutation checks (removing the idempotency check, the canceled guard, the paid-invoice guard, the in-flight guard) each make tests fail, which shows the suite detects those regressions.
