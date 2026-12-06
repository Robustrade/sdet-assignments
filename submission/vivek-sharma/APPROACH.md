# APPROACH

> Note: this file was added after the first implementation commit, not before it. It records the approach the
> solution follows and is kept consistent with `docs/TEST_STRATEGY.md` (detailed strategy) and `skill.md` (working plan).

## 1. Understanding of the assignment

The task is to build an **automated validation suite** (object-oriented test framework) for a Subscription & Billing
Service, not a product. The service moves subscriptions through `trialing → active → past_due → canceled`, driven by
API calls and by signed, asynchronous webhooks from an external payment provider.

What must be proven:
- API behaviour (create / get / cancel, plan change, validation errors, webhook request handling).
- State-machine correctness: the 7 documented transitions work; everything else is rejected or ignored.
- Persistence: subscriptions, invoices, webhook events and an audit log match the API result at every stage.
- Provider interaction through a mock: call count and arguments under success, decline and timeout.
- Mandatory: webhook idempotency (duplicate `event_id`) and state-machine invariants.
- Reliability: duplicates, out-of-order delivery, timeouts/declines, forged signatures, invalid transitions.
- Bonus: concurrent webhook delivery.

No service is supplied, so I build a minimal fixture (Express + in-memory `better-sqlite3`, TypeScript) and keep the
focus on test design.

## 2. Proposed test architecture

| Layer | Module | Responsibility |
|---|---|---|
| Fixtures / isolation | `tests/framework/TestEnvironment.ts` | Fresh DB, mocks and clock per test; scenario helpers drive the SUT through its real API/webhook path |
| API client | `ApiClient.ts` | Typed HTTP calls (Supertest); no transport details in specs |
| Test doubles | `doubles.ts`, `WebhookSimulator.ts` | `MockPaymentProvider` (success/decline/timeout, records calls), `FakeClock`, `SpyNotifier`; signed / forged / tampered / malformed webhooks |
| Builders | `builders.ts` | Webhook, subscription-request and customer builders |
| Repository | `repositories.ts` | Reads persisted state; no inline SQL in specs |
| Assertions | `assertions.ts` | API, provider, database and invariant assertions |
| Specs | `tests/specs/*.spec.ts` | Scenarios grouped by concern |

Patterns (only those actually in code): State machine transition table (`src/stateMachine.ts`), Builder,
Adapter/DI seam (`src/ports.ts`), Repository, Strategy for plan rules (`src/plans.ts`), Factory (`createApp`, `TestEnvironment`).

Real vs mocked: real = Express app, state machine, billing rules, SQLite, HMAC check. Doubles = payment provider,
clock, notifier, inbound webhooks.

Workflow: Red (failing spec) → Blue (minimum service code) → Green (refactor into builders/assertions/helpers).

## 3. Scenarios

### API
- Create `basic` → charged immediately, `active`; create `pro` → `trialing` with `trial_ends_at = now + 14d`, no charge.
- GET returns the same payload as creation; unknown id → 404.
- Validation: unknown plan (422), missing fields (400), unknown customer (404), invalid payment method (400), malformed JSON (400).
- Cancel: success; unknown id (404); already canceled (409).
- Plan change: allowed in `trialing`/`active`; rejected for unknown/same plan or other states.
- Webhook request handling: missing/forged/tampered/empty signature (401), malformed JSON (400), invalid payload shapes (400), unknown subscription (404). Each asserts nothing was written.

### Database
- `subscriptions`, `invoices`, `webhook_events`, `subscription_events` checked after every lifecycle step, and compared with the API response.
- Invariants: `active` ⇒ successful invoice; `canceled` terminal; no duplicate processing; audit chain unbroken and ends at current status; timestamps coherent.
- Absence checks: rejected requests leave no rows and make no provider calls.

### Workflow (state machine)
- All 7 valid transitions through the real API/webhook path.
- Invalid transitions: `canceled → active`, `canceled → past_due` (every webhook type), `active → trialing`, API cancel from `past_due` rejected; unit test that every pair outside the table is rejected.

### Retry
- Provider retries failed charges and reports each result by webhook.
- `past_due` tolerates 3 further failed retries; the next failure → `canceled` (retries exhausted).
- A successful retry (`past_due → active`) settles the earlier failed invoice instead of creating a duplicate.
- Retry-after-decline end-to-end path.

### Duplicate requests
- Same webhook `event_id` delivered 2–5 times, sequentially and in parallel: one transition, one invoice, one `processed` plus N `duplicate_noop` rows, one notification, zero provider calls, 200 on every delivery.
- Replayed `payment.failed` and replayed *ignored* events are also no-ops.
- Known gap: `POST /subscriptions` itself has no idempotency key, so a repeated create request makes a second subscription. This is documented as a limitation, not tested as a feature.

### Failure
- Provider decline on creation → 402, `past_due`, failed invoice, no phantom `active`.
- Provider timeout on creation → 504, treated as a failed attempt, state and invoices stay consistent.
- Out-of-order delivery: failure after success for the same invoice is ignored; refund before payment is ignored and the payment still works afterwards; stale events for canceled subscriptions are ignored and recorded.
- Forged/tampered signatures rejected with no side effects.
- Concurrent delivery (bonus): parallel same-event and parallel succeeded+failed end in a single consistent state.

## 4. Limitations
See `docs/TEST_STRATEGY.md` section 10 (fixture authored by me, interface-level provider mock, single-process concurrency,
timeout modelled as a failed attempt, webhook amount not validated against plan price, no idempotency key on create).
