## Summary
An automated, multi-layer validation suite for a Subscription & Billing Service (TypeScript, Vitest, Supertest). No service was provided, so I built a small in-memory service fixture (Option 2) plus an object-oriented test framework around it. 125 tests cover the state machine, API contract, lifecycle workflows, persistence, webhook and request idempotency, transactional integrity under injected DB failures, refunds, the mocked payment provider, and end-to-end journeys. Full strategy: `docs/STRATEGY.md`.

## Test Strategy
- **Levels covered:** unit (state machine), API, workflow/lifecycle, database, provider mock, end-to-end.
- **In scope:** lifecycle transitions by provider charge, API and webhook; validation; duplicate API requests (Idempotency-Key) and duplicate, out-of-order and forged webhooks; provider success/decline/timeout; partial failures (DB failure after a successful charge); refunds and reconcile; persisted state vs API; limited concurrency (bonus).
- **Out of scope:** UI, real provider, performance, proration/tax/multi-currency, a real DB engine.
- **Real vs mocked:** Express app, service logic, repositories and HMAC verification are real and run in-process. Only the payment provider is a test double (`MockPaymentProvider`), and `WebhookSimulator` plays the provider calling us. The provider is the only external dependency, so everything else is exercised for real.

## OOP & Design Pattern Choices
- **State machine (transition table):** `src/subscription.ts` (`TRANSITIONS`, `Subscription.apply`). Status is private and changes only through `apply(trigger)`, so illegal transitions throw and cannot be reached from scattered call sites.
- **Dependency injection / port:** `PaymentProvider` interface in `src/paymentProvider.ts`, injected into `BillingService` via `BillingDeps`. Tests inject `MockPaymentProvider`.
- **Unit of work + Memento rollback:** `Store.transaction()` and `Subscription.snapshot/restore` make multi-row changes atomic, so tests can inject a DB failure mid-operation and prove nothing is half-applied.
- **Repository:** `src/store.ts` repositories; `tests/framework/BillingDb.ts` is a read-only facade so specs never touch raw data.
- **Builder:** `SubscriptionRequestBuilder`, `WebhookEventBuilder` keep scenarios focused on intent.
- **Factory:** `TestEnvironment.create()` builds an isolated world (store, mock, clock, app, clients) per test.
- **Provider seam:** `PaymentProvider.charge()`; injection point is `BillingService` constructor deps.

## API Validation Approach
- Typed `ApiClient` keeps transport out of specs; assertions on status codes and exact payload shape.
- Webhook request handling is tested separately from business logic in `api.spec.ts`: missing signature, forged signature, body tampered after signing (all 401), signed but malformed JSON, missing fields, unknown event type (400), unknown subscription (404), invoice/subscription mismatch (409). Each asserts no state change, no persisted event and no provider call.
- Failure scenarios: missing/invalid fields (400), unknown plan (422), unknown customer (404), cancel twice (409), unknown ids (404).

## Database Validation Approach
- **Entities:** subscriptions, invoices, webhook_events, audit log.
- **Invariants** (`InvariantChecker`, run after every journey step): API status equals persisted status; `active` implies at least one paid/refunded invoice; no duplicate invoices and no invoice charged twice; audit log is a gap-free chain ending at the current status with nothing after `canceled`; timestamps coherent.
- Persisted state is checked after each lifecycle step in `lifecycle.spec.ts` and `e2e.spec.ts`, not only at creation. A fresh store per test avoids stale data.

## Mock Payment Provider & Webhook Validation
- `MockPaymentProvider` scripts success/decline/timeout and records calls. Assertions: exact call count per genuine attempt, exact arguments (amount, currency, customer, payment method, idempotency key = invoice id), and no calls for rejected creation, cancel, GET or webhooks.
- **Idempotency:** same `event_id` delivered N times gives one transition, one invoice, `deliveries = N`, no provider call; replaying one `payment.failed` does not burn the retry budget; a forged delivery does not consume the `event_id`; 5 parallel duplicates are applied exactly once.
- **Partial failure / atomicity** (`transactions.spec.ts`): a DB error is injected mid-operation (webhook, cancel, create, and after a successful provider charge). Assertions: state, invoices, event records and audit log are unchanged; redelivery then succeeds; the charged-but-unpersisted case leaves a `pending` invoice with a provider reference, refuses a second charge, and is healed by the provider webhook.
- **Duplicate requests** (`idempotencyKey.spec.ts`): replay, key reuse with a different body (422), no-key behaviour, failed attempts do not poison the key, 3 parallel requests = 1 subscription + 1 charge.
- **Refunds** (`refunds.spec.ts`): refund webhooks (after cancel, replay, late success/failed on a refunded invoice), automatic refund when money moves after cancellation (race and timeout cases), outbox-style `refund_due` + `/internal/reconcile` retry with the same idempotency key.
- **Out-of-order/stale:** `payment.failed` after `payment.succeeded` for the same invoice is ignored (no regression); events for a canceled subscription are ignored and create no records; a provider timeout is resolved later by a webhook for the same invoice.

## State-Machine / Lifecycle Coverage
- **Valid transitions tested:** all seven in the brief, plus renewal (`active -> active`) and failed retry (`past_due -> past_due`), each via provider charge, API and/or webhook.
- **Invalid transitions proven impossible:** full 4x4 status x trigger matrix (7 invalid combinations) at unit level; `canceled -> active` via stray webhook; cancel from `past_due`; billing a canceled subscription.
- **Confidence:** I also ran manual mutation checks (removing the duplicate-event check, the canceled guard, the paid-invoice guard, the in-flight guard, transaction rollback, the idempotency-key lookup, the auto-refund and the provider-reference save); each made tests fail.

## Test Architecture
`tests/framework/` holds reusable pieces (`TestEnvironment`, `ApiClient`, `MockPaymentProvider`, `WebhookSimulator`, builders, `BillingDb`, `InvariantChecker`); `tests/*.spec.ts` hold scenarios grouped by intent (state machine, API, lifecycle, idempotency, provider, e2e). Transport, signing, data construction and invariants each live in one place, so specs read as behaviour and changes stay local.

## Validation
```
npm install
npm test            # 125 passed
npm run build       # tsc --noEmit, clean
```

## Known Limitations / Next Steps
- In-memory store: atomicity is simulated by `Store.transaction()` (snapshot/rollback), not a real database, so isolation levels, deadlocks and lock contention are not exercised; concurrency tests cover in-process async interleavings only.
- A success webhook for an unknown invoice on a canceled subscription is ignored and not refunded; a `payment.refunded` arriving before its payment is ignored (would need event buffering).
- Plan changes (upgrade/downgrade, proration) are not implemented: the brief lists no endpoint or scenarios for them, so I kept the scope on the mandatory categories. Next step would be a `change-plan` operation with proration rules.
- Notification side effects are not modelled; no signature timestamp/replay window.
- Next: real DB (SQLite/Postgres) with concurrent workers and real transactions, contract tests against the provider's real schema, property-based tests over transition sequences.

## Responsible AI Usage
<!-- Aniket: write this part yourself, honestly. -->
- Did you use AI tools?
- Where did they help?
- What did you personally verify or correct?

## Author Checklist
- [ ] Linting passes (no linter is configured in this submission; N/A unless you add one)
- [ ] Type check passes (`npm run build` / `tsc --noEmit`)
- [ ] Test suite passes
- [ ] Schema/setup validation passes (N/A, no schema)
- [ ] Every listed lifecycle transition is exercised by at least one test
- [ ] At least two invalid transitions are proven impossible
- [ ] Webhook idempotency (duplicate `event_id`) is tested
- [ ] README was tested from a clean setup
