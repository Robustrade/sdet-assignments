# Test Strategy — Subscription & Billing Service

> Written before the bulk of the automation code (documentation-first). Kept in sync as slices land.

## 1. Assumptions about the System Under Test

- No service is provided, so a **minimal in-process fixture** (Express + `better-sqlite3`, in-memory) is built under `src/` (assignment Option 2/3, hybrid).
- Plans: `basic` (1900 USD, 0-day trial → charged immediately) and `pro` (4900 USD, 14-day trial).
- Lifecycle is the 7-edge table from the assignment; every other transition is invalid and rejected/ignored, never silently accepted.
- Webhook auth: `X-Provider-Signature` = HMAC-SHA256 (hex) over the **raw** body with a shared secret.
- Retries: the provider retries failed charges and reports each result by webhook. After the initial failure the service tolerates `MAX_RETRIES = 3` further failures in `past_due`; the next failed retry triggers `RETRIES_EXHAUSTED` → `canceled`. No real scheduler is involved.
- Trial end is reported by the provider (webhook), not by a timer: the first `payment.succeeded` / `payment.failed` for a `trialing` subscription is the "trial ends" event.
- A plan with no trial (`basic`) is created `trialing`, charged immediately and moves to `active` (or `past_due` on decline/timeout) inside the same request. A declined or timed-out creation still persists the subscription (`past_due`) and a `failed` invoice so the failure is auditable.
- Status codes (assumed contract):

| Endpoint | Success | Failures |
|---|---|---|
| `POST /subscriptions` | 201 | 400 missing/invalid fields or malformed JSON, 404 unknown customer, 422 unknown plan, 402 decline, 504 provider timeout |
| `GET /subscriptions/{id}` | 200 | 404 |
| `POST /subscriptions/{id}/cancel` | 200 | 404, 409 already canceled / not cancelable (`past_due`) |
| `POST /subscriptions/{id}/change-plan` | 200 | 400 missing plan, 404, 409 same plan / state not `trialing`/`active`, 422 unknown plan |
| `POST /webhooks/payment-provider` | 200 (processed, ignored and duplicate) | 400 malformed/invalid payload, 401 bad/missing signature, 404 unknown subscription |

Webhook business rules (`src/services.ts`):

| Event | Rule |
|---|---|
| `payment.succeeded` | canceled → ignored; invoice already paid/refunded → ignored; `trialing` → `active`; `past_due` → `active`; `active` → recurring invoice recorded, no state change |
| `payment.failed` | canceled → ignored; invoice already settled (out-of-order) → ignored; `trialing`/`active` → `past_due`; `past_due` → stays, or `canceled` once retries are exhausted |
| `payment.refunded` | only for a `paid` invoice → `refunded`; never changes subscription state; otherwise ignored |

## 2. Scope

**In scope:** API contract/validation, lifecycle state machine, persistence (subscriptions, invoices, webhook_events, audit log), mocked provider interaction, webhook signature + idempotency + ordering, end-to-end flows, invariants.
**Out of scope:** UI, real provider, performance, dashboards, proration/tax/multi-currency. Concurrency is a **bonus**.

## 3. Test Levels

| Level | Specs |
|---|---|
| Unit | `unit.spec.ts` (state machine, signature, framework sanity) |
| API contract | `api.spec.ts` (A, B, plan change), webhook request handling in `webhook-delivery.spec.ts` |
| State machine (integration) | `lifecycle.int.spec.ts` (all 7 valid transitions + invalid ones) |
| Database | `persistence-e2e.int.spec.ts` (G + required invariants; DB assertions in every spec) |
| Mock integration | `provider.spec.ts` (C, F), idempotency/ordering in `webhook-delivery.spec.ts` |
| End-to-end | `persistence-e2e.int.spec.ts` (E2E block) |
| Bonus | concurrency block in `webhook-delivery.spec.ts` |

## 4. Real vs Mocked

| Component | Real / Double | Why |
|---|---|---|
| Express app, routing, validation | Real | Behaviour under test |
| State machine, billing logic | Real | Behaviour under test |
| SQLite (in-memory) | Real | Persistence is asserted; real SQL catches constraint bugs |
| Signature verification | Real | Security behaviour under test |
| Payment provider | **Mock** (`MockPaymentProvider`) | External dependency; success/decline/timeout must be controllable |
| Clock | **Fake** (`FakeClock`) | Trial end / retries without sleeping |
| Notifier | **Spy** (`SpyNotifier`) | Prove side effects fire once |
| Inbound webhooks | **Simulated** (`WebhookSimulator`) | Signed, forged, tampered, malformed payloads |

## 5. Design Patterns (only those present in code)

| Pattern | Location | Problem solved |
|---|---|---|
| State machine (transition table) | `src/stateMachine.ts` | Single place status is derived; illegal transitions unreachable |
| Builder | `tests/framework/builders.ts` | Scenarios read as intent |
| Adapter / DI seam | `src/ports.ts`, `createApp(deps)` | Swap real provider for mock |
| Repository | `tests/framework/repositories.ts` | No inline SQL in tests |
| Strategy (plan rules) | `src/plans.ts` | Price/trial rules not scattered as branches |
| Factory | `createApp`, `TestEnvironment.create()` / `useTestEnvironment()` | One-line isolated environment per test |

## 6. API Contracts

Webhook payload: `event_id, type (payment.succeeded|failed|refunded), subscription_id, invoice_id, amount, currency`.
Subscription response: `id, customer_id, plan, status, trial_ends_at, created_at, updated_at, canceled_at`.
Error responses: `{ "error": "<code>", ... }`; decline/timeout on creation additionally return the persisted `subscription`.

## 7. Database Entities & Invariants

Entities: `customers`, `plans`, `subscriptions`, `invoices`, `webhook_events`, `subscription_events` (see `src/db/schema.sql`).

Invariants (see `InvariantAssertions`):
1. `active` ⇒ ≥ 1 successful invoice (`paid`, or `refunded` since a refund implies it was paid)
2. `canceled` is terminal (never transitions again)
3. Duplicate webhook ⇒ no duplicate invoice / payment / charge
4. Provider called at most once per genuine billing attempt
5. Persisted status == API-visible status
6. Plan price/trial consistent between creation and billing
7. Exactly one audit row per state change; audit chain unbroken and ends at current status

## 8. Webhook / Idempotency Strategy

- Every delivery is written to `webhook_events`. A **partial unique index** (`event_id WHERE outcome != 'duplicate_noop'`) makes double-processing a DB-level impossibility.
- First delivery → `processed` (or `ignored_invalid_transition`); replays → `duplicate_noop`, 200 response, no state change, no invoice, no provider call, no notification.
- Out-of-order: transitions are validated by the state machine; stale/illegal events are ignored **and recorded**.
- Signature/payload checks are tested separately from business logic.

## 9. Seeding, Cleanup, Stale-Data Avoidance

- `TestEnvironment.create()` / `useTestEnvironment()` builds a fresh in-memory DB, mock provider, fake clock and spy per test; `teardown()` closes it.
- Seeding only via builders; plans seeded by `createDatabase()`.
- Tests assert **absence** (row counts, zero provider calls), not just presence.

## 10. Known Limitations

- SUT is a fixture authored by me: tests prove the design, not a real service. To avoid a suite that is green by construction, I ran a manual mutation check (disabled idempotency, disabled the stale-failure guard, disabled signature verification): 14 tests failed across 3 spec files, then the mutations were reverted.
- Provider mocked at the interface level (no HTTP/`nock` layer).
- Node + `better-sqlite3` run the webhook handler synchronously, so the concurrency bonus proves observable behaviour under parallel requests but cannot expose true multi-process races.
- Plan change is deliberately minimal: no proration and no charge; it is audited with `from == to`.
- A timed-out charge is treated as a failed attempt (`past_due` + `failed` invoice). A real system would reconcile an unknown outcome; that is out of scope.
- Webhook `amount` is stored as received and not validated against the plan price.
- Not covered: multi-currency, taxes, a real retry scheduler, multi-process concurrency.
