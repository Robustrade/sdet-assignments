## Summary

Hybrid fixture and automated suite for the subscription billing assignment. No service was provided, so `submission/Neeraj-kumar-singh` contains a small TypeScript billing service plus Vitest scenarios that drive it over HTTP. The payment provider is a fake injected through an interface. The suite covers the API, every lifecycle edge, invalid transitions, duplicate and conflicting webhooks, out-of-order delivery, persistence, provider exceptions, and provider call arguments.

## Test Strategy

- Levels covered: API contract and validation, webhook HTTP checks (signature and payload) separate from business rules, state-machine transitions, repository-level persistence, mock provider interactions, and one end-to-end create → bill → refund path.
- In scope: create, get, cancel, the `POST /subscriptions/{id}/bill` billing-job seam, signed `payment.succeeded` / `payment.failed` / `payment.refunded` webhooks, plans `basic` and `pro`, invoices, webhook receipts, and the audit log.
- Out of scope: UI, a real card network, proration, tax, multi-currency, concurrent webhook races, and a durable SQL database.
- What is real vs stubbed/mocked, and why: HTTP routing, the transition table, HMAC verification, and the in-memory repositories are real fixture code, so tests fail if those rules drift. `FakePaymentProvider` and `RecordingNotifier` are test doubles so success, decline, and timeout are deterministic and call arguments can be asserted. Each test starts its own server and database so leftover rows cannot cause a false pass.

## OOP & Design Pattern Choices

- State table: `SubscriptionStateMachine` in `src/domain/subscription-state-machine.ts`. Status changes only happen by passing a trigger. Illegal pairs throw `InvalidTransitionError`, which keeps call sites from writing a new status string directly.
- Value object: `Plan` in `src/domain/plans.ts`. Price, currency, and trial length live on the plan. `requiresImmediateCharge()` replaces plan-id branches in the service.
- Factory: `PlanCatalog.createDefault()` builds `basic` (1900 USD, 14-day trial) and `pro` (4900 USD, no trial) in one place.
- Builder: `SubscriptionRequestBuilder` and `WebhookPayloadBuilder` in `tests/support/builders.ts`, so scenarios read as intent.
- Repository: `CustomerRepository`, `SubscriptionRepository`, `InvoiceRepository`, `WebhookEventRepository`, and `AuditLogRepository` in `src/persistence/repositories.ts`. Assertions go through these types.
- Payment-provider seam: `PaymentProvider.charge` in `src/domain/types.ts`. `BillingService` takes it in the constructor. The fixture passes `FakePaymentProvider` as the provider through `startBillingApp`. Production code never imports the fake.

## API Validation Approach

- `BillingApiClient` sends create, get, cancel, and bill, and the assertions check status codes plus the response shape (`id`, `customer_id`, `plan`, `payment_method_id`, `status`, `failure_count`).
- Webhook HTTP checks run before business rules. The server verifies `X-Provider-Signature` (HMAC-SHA256 of the raw body) first. Missing, wrong-secret, and tampered-body signatures return 401 and write no webhook row. A valid signature with broken JSON or missing fields returns 400 and writes no row. An amount that does not match the plan returns 400 and does not change the subscription. Unknown subscriptions return 404 without persistence.
- Failure scenarios covered: unknown plan, missing customer id, unknown customer, payment method not attached to the customer, unknown subscription, cancel of an already-canceled subscription, and cancel of a `past_due` subscription.

## Database Validation Approach

- Entities checked: `subscriptions`, `invoices`, `webhook_events`, and `audit`. Customers are seed data.
- Invariants: the API body matches the subscription row; `active` always has at least one `succeeded` invoice; a decline does not write a `succeeded` invoice; invoice amount, currency, provider reference, and timestamp match expectations; audit events have expected content and order; rejected creates leave no audit rows; a duplicate `event_id` keeps a single webhook row and increments `deliveryCount`.
- Checks happen after create, after each bill or webhook, and again on a later GET. `expectNoContradictoryRecords` walks every subscription in that test's database. Each test uses a new `MemoryDatabase`, so stale rows from another test are not visible.

## Mock Payment Provider & Webhook Validation

- `FakePaymentProvider` records every `charge` and returns a scripted success, decline, timeout, or thrown error. Tests assert call count and arguments: customer, payment method, amount, currency, subscription id, and idempotency key (`create_{id}` or `bill_{id}_{attempt}`).
- The same raw webhook posted twice returns `applied` then `duplicate`. One invoice is stored, one notification is sent, and `deliveryCount` is 2. Replayed webhooks do not call the provider.
- A `payment.failed` event for an invoice that is already `succeeded` is stored as `stale` and leaves an `active` subscription in place. A failed webhook followed by a succeeded webhook for the same invoice recovers to `active` without a second provider charge.
- A timeout on trial-end billing leaves `trialing` and writes no invoice. A timeout on immediate `pro` creation rolls the insert back. A decline moves the subscription to `past_due` and stores a failed invoice.

## State-Machine / Lifecycle Coverage

- Valid transitions tested through the API or bill seam: `trialing → active` (first charge succeeds), `trialing → past_due` (first charge fails), `active → past_due` (recurring charge fails), `past_due → active` (retry succeeds), `past_due → canceled` (three failures), `active → canceled`, `trialing → canceled`.
- The same status pairs are also driven by webhooks for `trialing → active` (`payment.succeeded`) and `active → past_due` (`payment.failed`).
- Invalid transitions proven impossible: `payment.succeeded` and `payment.failed` after cancel are ignored without changing `canceled`; `POST /subscriptions/{id}/cancel` while `past_due` returns 409 and the row stays `past_due`. The transition table unit check rejects invalid triggers.
- These tests lock the diagram in two places: the table (`npm run validate-schema`) and the HTTP behavior. A string assignment that skipped the table would fail one of them.

## Test Architecture

`tests/support/fixture.ts` seeds customers, injects the fake provider and notifier, and binds a fresh app per test. Scenarios talk only to `BillingApiClient`, the builders, and `BillingAssertions`. Assertions hide repository lookups, provider call checks, and API-to-database comparison. Adding a case means a new `it` in the matching folder (`api`, `lifecycle`, `webhooks`, `provider`, `persistence`, `flows`) without a new query or HTTP helper.

## Validation

Verified from `submission/Neeraj-kumar-singh` after a clean install:

- `npm ci` — passed
- `npm test` — 8 files, 45 tests passed
- `npm run typecheck` — passed
- `npm run lint` — passed (`tsc --noEmit`)
- `npm run validate-schema` — 3 tests passed
- `npm audit` — zero vulnerabilities

## Known Limitations / Next Steps

- Persistence is in-memory. It will not catch SQL isolation or migration bugs.
- Billing attempts for the same subscription are serialized. Concurrent webhook delivery is not serialized or proven.
- `POST /subscriptions/{id}/bill` stands in for a clock-driven worker. Trial length is asserted on the plan object; tests do not wait 14 days.
- Refunds mark the invoice and do not cancel the subscription.
- A zero-trial plan is implemented as insert `trialing`, charge, then transition. A timeout on that first charge deletes the row.
- `npm run lint` is the TypeScript compiler. There is no separate style linter.
- With more time I would add a SQL repository against the same interfaces and a concurrent duplicate-delivery test.

## Responsible AI Usage

- Did you use AI tools? Yes. AI assistance was used to review and implement parts of the fixture, tests, and documentation.
- Where did it help? It helped identify missing edge cases and improve coverage for audit events, provider references, webhook signatures, cancellation, and retry exhaustion.
- What was verified in this workspace? A clean `npm ci`, all 45 Vitest tests, typecheck, lint, schema validation, and `npm audit` were run successfully. The candidate should personally review the final diff and confirm the design and Responsible-AI statement before submitting.

## Author Checklist

- [x] Linting passes (`npm run lint`, which is `tsc --noEmit`)
- [x] Type check passes (`npm run typecheck`)
- [x] Test suite passes (`npm test`, 45 tests)
- [x] Schema/setup validation passes (`npm run validate-schema`)
- [x] Every listed lifecycle transition is exercised by at least one test
- [x] At least two invalid transitions are proven impossible
- [x] Webhook idempotency (duplicate `event_id`) is tested
- [x] README was tested from a clean setup (`npm ci` then the commands above)
