## Summary
Hybrid approach (Option 3): a small Express + SQLite subscription/billing fixture, and an
object-oriented test framework around it. The payment provider is faked behind an
interface, and webhooks are built and signed by the tests.

Everything is under `submission/kathiresan-ar/`. The full strategy is in `docs/TEST_STRATEGY.md`.

I focused on the mandatory parts (state machine, idempotency, persistence, provider
interaction) and left out the bonus concurrency work and a few extras. They're listed at
the bottom.

## Test Strategy
- **Levels covered:** unit (transition table), API contract, state machine through the
  real app, DB/persistence invariants, mocked provider interaction, one end-to-end flow.
- **In scope:** create/get/cancel, webhook HTTP handling (signature, malformed, schema),
  every lifecycle transition, idempotency, out-of-order events, provider success /
  decline / timeout, audit trail.
- **Out of scope:** concurrent webhooks, notifications, proration/plan changes, taxes,
  multi-currency, real provider, real scheduler, performance, linting.
- **Real vs mocked:**
  - Real: Express app (in-process via Supertest), business rules, SQLite (in-memory,
    constraints + transactions on).
  - Fake: payment provider (`FakePaymentProvider`), clock (`ManualClock`), scheduler
    (tests call `runBilling(id)`).
  - Simulated: webhook delivery (`WebhookSimulator`). It signs with its own HMAC code, not
    the service's helper, so a signing bug in the service would show up.

## OOP & Design Pattern Choices
| Pattern | Where | Why it's there |
|---|---|---|
| Explicit transition table | `src/domain/lifecycle.ts` | All legal moves in one place. `SubscriptionRepository.transition()` is the only code that writes `status` and it always goes through the table, so an illegal move throws instead of being written. |
| Strategy | `src/domain/plans.ts` – `TrialFirstPlan`, `ChargeUpfrontPlan` | basic charges upfront, pro starts a trial. The service asks the plan instead of branching on its name. |
| Interface seam + DI | `src/provider/PaymentProvider.ts`, injected in `src/app/compose.ts` | Tests inject `FakePaymentProvider`. There is no real implementation in the fixture. |
| Repository | `src/persistence/repositories.ts` | No SQL in tests. Service and tests read state the same typed way. |
| Builder | `tests/support/builders/` | Tests only state the field they care about, e.g. `aPaymentFailedEvent().forInvoice(inv)`. |
| Factory / fixture | `tests/support/TestEnvironment.ts` | One call builds an isolated world: DB, clock, fake, app, client, simulator, verifier. |

**Provider seam:** `PaymentProvider.charge(ChargeRequest)` returns `succeeded` / `declined`
or throws `ProviderTimeoutError`. It's injected through `composeApp({ provider })`.

## API Validation Approach
- `SubscriptionApiClient` wraps every endpoint. Tests assert the exact response shape
  (`toEqual` on the whole DTO for create/get) and the error envelope `{ error: { code, … } }`.
- Validation failures (missing fields, wrong type, unknown plan/customer, someone else's
  payment method, malformed JSON) assert the status + code, **and** that nothing was
  persisted and the provider wasn't called.
- Webhook **HTTP handling** is tested on its own in `api-contract.spec.ts`: missing
  signature, wrong secret, body tampered after signing → 401. Signed non-JSON → 400.
  Schema-invalid → 400. None of these create a `webhook_events` row. Webhook **business
  logic** is in `webhooks.spec.ts`.

## Database Validation Approach
- **Entities:** `subscriptions`, `invoices`, `webhook_events`, `audit_log`.
- **Invariants** (`BillingVerifier.holdsInvariants`): API == DB status/plan; `active` ⇒ a
  paid invoice exists; `canceled` ⇔ `canceled_at`; the audit log is one unbroken chain
  ending at the current status; ≤ 1 pending invoice; invoice price == plan price; paid
  invoices have unique charge ids; timestamps are coherent.
- **Every stage:** `persistence.spec.ts` walks trialing → past_due → active → renewal →
  canceled and runs the invariants after each step, plus invoice and audit assertions.
- There's also a test that forces a DB error halfway through a webhook (a SQLite trigger)
  and proves the transaction leaves no partial writes.

## Mock Payment Provider & Webhook Validation
- `FakePaymentProvider` queues outcomes per call (`willDecline().willSucceed()`) and records
  every `ChargeRequest`. Tests assert the full argument object (customer, payment method,
  amount, currency, idempotency key = invoice id) and call counts. They also check the
  "must not call" cases: trial creation, rejected creation, any webhook, a billing run while
  a charge is still pending, a second run in the same period, and canceled subscriptions.
- **Idempotency:** the same `event_id` delivered 2–3 times → one transition, one audit
  entry, one invoice, zero provider calls, one `webhook_events` row with `delivery_count`
  incremented. A duplicate failure doesn't count as an extra failed attempt.
- **Out-of-order / stale:** once an invoice is settled, later events for it are ignored
  (`invoice_already_settled`). Tested both ways (failed-after-succeeded and
  succeeded-after-failed). Events for canceled subscriptions are ignored as well.

## State-Machine / Lifecycle Coverage
- **Valid (all 7 from the diagram):** trialing→active, trialing→past_due, active→past_due
  (webhook), past_due→active, past_due→canceled (3 failed attempts), active→canceled,
  trialing→canceled. The two self-loops (renewal, failed retry) are covered too.
- **Invalid, proven impossible:** canceled→active via a stray `payment.succeeded`,
  canceled→past_due via `payment.failed`, canceled→(billing) never charged, cancel twice
  (409), past_due→canceled via API (409). The unit spec also checks every (state, trigger)
  pair that isn't in the table throws.
- **Confidence:** during development the code was broken on purpose (duplicate check
  removed, canceled guard removed, `canceled → active` added to the table). Each change
  made specific tests fail, and was then reverted.

## Test Architecture
`TestEnvironment` (fixture) → `SubscriptionApiClient` (transport) → `FakePaymentProvider`
and `WebhookSimulator` (external side) → `BillingVerifier` (assertions/invariants) →
`SubscriptionScenarios` (given-state helpers) → builders → specs grouped by concern.

It's maintainable because a new scenario is usually 3–6 lines (given / act / verify) and
contract changes are absorbed in one class. Each test gets a fresh DB, so tests don't
depend on order.

## Validation
```
npm ci
npm run build            # tsc --noEmit – passes
npm test                 # 8 files, 93 tests – pass
npm run validate-schema  # passes
```
The deliberate-bug checks above were run with Claude Code, and the README steps were run from a fresh clone.

## Known Limitations / Next Steps
- No concurrency tests (bonus). With SQLite + one process they wouldn't prove much. I'd
  do them against Postgres with parallel requests and row locks.
- Refunds: implemented and covered by one test only. They don't change subscription state.
- Upfront `basic` charge timeout → 504 with nothing stored, but the card may actually have
  been charged. That needs a reconciliation job.
- A pending invoice on a subscription that gets canceled stays pending.
- Tests and service share the repository classes (a mapping bug could hide on both sides).
- No lint config; no coverage report.
- Next: concurrency tests, a contract test against the provider's real webhook schema, and
  a coverage check that every transition in the table is exercised by an integration test.

## Responsible AI Usage
- **Did you use AI tools?** Yes. I used Claude Code throughout, and it did most of the hands-on writing.
- **Where did they help?** It produced the test strategy document, the service fixture, the
  test framework classes (environment, API client, fake payment provider, webhook simulator,
  builders, verifier), the specs, and the README/PR wording. It also handled setup work: the
  project config, the fork, and pushing the branch. It's credited as co-author on the commits.
- **What did I personally decide, verify or correct?**
  - **Scope:** I chose to cover all the mandatory categories in depth (state machine,
    idempotency, persistence, provider mocking) and to leave out the bonus and extra items:
    concurrency, notifications, linting and deep refund handling. That follows the brief's
    "depth over breadth".
  - **Process:** I followed the recruiter's instruction to raise an approach PR first and
    push the implementation afterwards.
  - **Ground rules:** before relying on AI, I checked the assignment brief and the
    recruiter's email to confirm AI use was allowed, and I chose to keep the AI co-author
    attribution visible.
  - **Understanding the design:** I had the OOP and design-pattern choices explained to me,
    so I can justify why each pattern is there (transition table, Strategy, provider
    interface/DI, Repository, Builder, fixture factory).

## Author Checklist
- [ ] Linting passes – no linter configured (see limitations)
- [x] Type check passes (`npm run build`)
- [x] Test suite passes
- [x] Schema/setup validation passes
- [x] Every listed lifecycle transition is exercised by at least one test
- [x] At least two invalid transitions are proven impossible
- [x] Webhook idempotency (duplicate `event_id`) is tested
- [x] README was tested from a clean setup
