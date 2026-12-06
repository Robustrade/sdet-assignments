## Summary
An object-oriented test framework plus a minimal in-process Subscription & Billing service fixture (Express + in-memory `better-sqlite3`, TypeScript). The suite proves behaviour at four levels (API, state machine, database, mocked payment provider) and end to end. 116 tests; every mandatory category (D idempotency, E state-machine invariants) and the concurrency bonus are covered.

## Test Strategy
- Levels covered: unit, API contract, state-machine (integration), database, mock-provider interaction, end-to-end, bonus concurrency.
- In scope: subscription create/get/cancel/change-plan, webhook handling (signature, payload, idempotency, ordering), persistence of subscriptions / invoices / webhook_events / audit log, provider call count + arguments.
- Out of scope: UI, real provider, performance, proration/tax/multi-currency, a real retry scheduler.
- Real vs mocked: real = Express app, routing/validation, state machine, billing rules, SQLite, HMAC verification. Doubles = payment provider (`MockPaymentProvider`), clock (`FakeClock`), notifier (`SpyNotifier`), inbound webhooks (`WebhookSimulator`). Real SQL and routing are kept so persistence and HTTP behaviour are genuinely asserted; only true external dependencies and time are doubled.
- Full detail: `docs/TEST_STRATEGY.md` (written first).

## OOP & Design Pattern Choices
- **State machine (transition table)**: `src/stateMachine.ts`. `SubscriptionStore.transition()` is the only writer of `subscriptions.status` and always goes through `SubscriptionStateMachine.next()`, so illegal transitions are structurally unreachable.
- **Builder**: `tests/framework/builders.ts` (`WebhookEventBuilder`, `SubscriptionRequestBuilder`, `CustomerBuilder`). Scenarios read as intent.
- **Adapter / DI seam around the provider**: `PaymentProvider`, `Clock`, `Notifier` in `src/ports.ts`, injected via `createApp(deps)`; tests inject `MockPaymentProvider`.
- **Repository**: `tests/framework/repositories.ts`; no inline SQL in specs.
- **Strategy (plan rules)**: `src/plans.ts`; price/trial rules live in one place.
- **Factory**: `createApp(deps)` and `TestEnvironment.create()` / `useTestEnvironment()` build an isolated environment per test.
- Provider seam: the `PaymentProvider` interface, injected through `createApp`.

## API Validation Approach
- A typed `ApiClient` (Supertest) keeps transport out of specs; `ApiAssertions` checks status codes and payload shape.
- Webhook request handling (401 missing/forged/tampered/empty signature, 400 malformed JSON, 400 invalid payload shapes, 404 unknown subscription) is tested in its own block, separate from business rules, and each case asserts nothing was written.
- Failure scenarios: unknown plan, missing fields, unknown customer, invalid payment method, malformed JSON, double cancel, invalid plan changes.

## Database Validation Approach
- Entities checked: `subscriptions`, `invoices`, `webhook_events`, `subscription_events` (audit).
- Invariants (`InvariantAssertions`): active ⇒ successful invoice; canceled is terminal; no duplicate processing; audit chain unbroken and ends at current status; timestamps coherent.
- `checkpoint()` asserts persisted state == API-visible state after every step of a full lifecycle, not just at creation.

## Mock Payment Provider & Webhook Validation
- `MockPaymentProvider` implements `PaymentProvider` with configurable success / decline / timeout (single or sequence) and records calls; specs assert count AND arguments (amount, currency, customer, payment method, per-invoice idempotency key).
- No provider call is made for rejected creation, replayed webhooks, webhook-driven transitions or cancel.
- Idempotency (duplicate `event_id`) is proven with: one transition, one invoice, one `processed` + N `duplicate_noop` rows, one notification, zero provider calls, 200 on every delivery.
- Out-of-order: `payment.failed` after `payment.succeeded` for the same invoice is ignored; refund-before-payment is ignored and the payment still works afterwards; stale events for canceled subscriptions are ignored and recorded.

## State-Machine / Lifecycle Coverage
- All 7 documented transitions are exercised through the real API/webhook path, each with DB, audit and invariant checks.
- Invalid transitions proven impossible: canceled → active, canceled → past_due (all three webhook types), active never returns to trialing, past_due API cancel rejected, plus a unit test that every pair outside the table is rejected.
- Confidence: a mutation check (disabled idempotency, disabled stale-failure guard, disabled signature verification) made 14 tests fail across 3 spec files.

## Test Architecture
`tests/framework/` has one module per layer: `TestEnvironment` (fixtures/isolation + scenario helpers), `ApiClient`, `doubles` (provider/clock/notifier), `WebhookSimulator`, `builders`, `repositories`, `assertions`. `tests/specs/` groups scenarios by concern. Each test gets a fresh in-memory DB, mocks and clock, so there is no shared state or stale data, and specs are order-independent.

## Validation
`npm ci`, `npm run lint`, `npm run build` (`tsc --noEmit`), `npm test` (116 passing), `npm run validate-schema`.

## Known Limitations / Next Steps
- The service is a fixture I wrote, so tests prove the design rather than a real service.
- Provider mocked at the interface level (no `nock`/`msw` HTTP layer).
- Single-process concurrency only; a timeout is modelled as a failed attempt.
- Webhook `amount` is stored as received, not validated against plan price.
- Next: contract tests against a real provider sandbox, a real retry scheduler, multi-process race tests.

## Responsible AI Usage
- Yes, I used an AI assistant (GitHub Copilot).
- It helped draft the plan, scaffold the framework and write the service fixture and specs.
- I reviewed the design, chose the patterns and assumptions, ran lint/type-check/tests, and ran the mutation check to confirm the tests fail when behaviour is broken. (Edit this section with your own account before submitting.)

## Author Checklist
- [x] Linting passes
- [x] Type check passes (`npm run build` / `tsc --noEmit`)
- [x] Test suite passes
- [x] Schema/setup validation passes
- [x] Every listed lifecycle transition is exercised by at least one test
- [x] At least two invalid transitions are proven impossible
- [x] Webhook idempotency (duplicate `event_id`) is tested
- [x] README was tested from a clean setup (`rm -rf node_modules && npm ci`, then lint/build/test/validate-schema)
