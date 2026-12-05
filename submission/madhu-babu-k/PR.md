## Summary

A test suite for a Subscription & Billing Service, built on the hybrid option: a small Express + SQLite (in-memory) service fixture, with a mocked payment provider behind an interface. I wrote [STRATEGY.md](STRATEGY.md) before any code, and it is the spec. The work was done test-first in 14 steps (see `git log`).

- **18 spec files, 221 tests**, all passing in about 1 s.
- **7 global invariants** are checked automatically after every test.
- The service covers create, get, cancel, the trial-end billing run, and signed webhooks (`payment.succeeded`, `payment.failed`, `payment.refunded`).

## Test Strategy

- **Levels covered:**
  - Unit: the state-machine table, the plan catalog and HMAC verification.
  - Component/API (the main layer): HTTP → service → SQLite, in process through Supertest.
- **In scope:** the lifecycle state machine; create, get and cancel; trial-end billing; provider calls, declines and timeouts; webhook signature, payload, idempotency and ordering; persistence of subscriptions, invoices, payments, webhook events and the audit log.
- **Out of scope:** plan changes, proration, renewals, dunning, retries, tax, multiple currencies, a real provider and performance (STRATEGY.md section 2).
- **Real vs mocked:**
  - Real: Express, the services, SQLite with its constraints, and the HMAC code.
  - Mocked: the payment provider (`MockPaymentProvider`) and time (`FakeClock`), the only two things that are external or non-deterministic.
  - Why: the database is real so that persistence checks run real SQL against real constraints.

## OOP & Design Pattern Choices

| Pattern | Where | Problem it solved |
|---|---|---|
| State (explicit transition table) | `src/domain/subscriptionStateMachine.ts` | Illegal moves throw `IllegalTransitionError`. The table drives the unit tests: 10 valid pairs plus every one of the 10 invalid pairs. |
| Strategy / dependency injection | `src/payment/PaymentProvider.ts`, `createApp(deps)` in `src/app.ts` | Tests swap in `MockPaymentProvider` and `FakeClock` without touching service code. |
| Builder | `tests/support/builders/*` | `aWebhook().failed().forInvoice(id).olderThan(t)`: tests state only what matters; the defaults keep payloads valid. |
| Repository | `src/repositories/*` | Keeps SQL out of services. `SubscriptionRepository.applyTransition` is the only way to change status: state-machine check, update and audit row in one transaction. |

**The payment provider seam:** the `PaymentProvider` interface has one method, `charge(request)`. It returns `succeeded` or `declined`, or throws `PaymentTimeoutError`. It is injected through `createApp({ db, paymentProvider, clock, webhookSecret })`, and no service code imports a concrete provider.

## API Validation Approach

- **Requests:** `src/http/validate.ts` checks the shape first (400 `INVALID_REQUEST` or `MALFORMED_JSON`), then the service checks business rules (422 `UNKNOWN_PLAN`, `UNKNOWN_CUSTOMER`, `UNKNOWN_PAYMENT_METHOD` or `PAYMENT_METHOD_NOT_OWNED`). Every error uses the shape `{error: {code, message}}`.
- **Responses:** compared in full with `toEqual` against the contract in STRATEGY.md section 5, not just the status code.
- **No side effects:** every rejected request in `api/validation.spec.ts` (28 tests) also asserts zero rows in every table and zero provider calls. Each 422 case runs for both plans, because the pro plan writes rows without calling the provider.
- **Webhook request handling is separate from webhook business logic:**
  - `src/http/webhookRoutes.ts` checks the signature over the raw bytes first (401), then the payload (`src/webhooks/parseWebhookEvent.ts`, 400). Only then does `WebhookService` run.
  - Request handling is tested in `webhooks/signature.spec.ts` (36 tests). The business rules are tested in `idempotency.spec.ts` and `ordering.spec.ts`.
- **Failure scenarios covered:**
  - Requests: missing, empty or wrongly typed fields; a body that isn't a JSON object, or isn't JSON at all; an unknown plan, customer or payment method; another customer's card.
  - Cancel: canceling twice (409); an unknown id (404).
  - Payments: a provider decline; a provider timeout.
  - Webhook signatures: missing, forged, a tampered body, re-serialised JSON, or a malformed header.
  - Webhook payloads: 15 invalid shapes, including an unknown event type.

## Database Validation Approach

- **Entities checked:** subscriptions, invoices, payments, webhook events and the transition audit log. Assertions go through `tests/support/assertions/DbInspector.ts`, which runs its own read-only SQL and refuses any statement that writes. It never uses the service's repositories.
- **Invariants:** the 7 checks in `tests/support/assertions/invariants.ts` run in `afterEach` for every context a test creates (`tests/support/setup.ts`):
  1. No active subscription without a successful payment.
  2. No audit-log transition out of canceled.
  3. Event ids and provider charge ids are unique.
  4. Provider calls match invoices: one call per invoice, and call amount = invoice amount = plan price.
  5. `GET` returns exactly what the database row holds.
  6. No active subscription has a failed latest invoice.
  7. Each subscription's status equals the target of its last audit row.
- **The checks are tested too:** `invariants/invariants.spec.ts` corrupts the data on purpose to prove each check fires. The exception is invariant 3, which the schema already enforces.
- **Every lifecycle stage is checked:** rows and audit entries are asserted after creation (paid, declined, timed out, trial), after a webhook settles or fails an invoice, after a refund, after cancel and after the billing run, not just at creation.

## Mock Payment Provider & Webhook Validation

- **Mock:** `tests/support/mocks/MockPaymentProvider.ts` is a `vi.fn()` with a queue of outcomes (`willSucceed`, `willDecline(reason)`, `willTimeout`) that records a copy of every request.
  - Tests assert the exact arguments: amount, currency, customer, payment method, and the invoice id as the idempotency key.
  - Tests also assert call counts. `billing/provider.spec.ts` counts calls across a whole lifecycle: rejected creation 0, basic plan 1, pro trial 0, billing run 1, second run 0, webhook replays 0.
- **Idempotency (duplicate `event_id`):** `webhooks/idempotency.spec.ts` (16 tests).
  - **Twice:** the second response is `duplicate`.
  - **5 sequential deliveries:** for each of the three event types, the state after the first delivery is unchanged by the next four.
  - **5 parallel deliveries:** exactly one is `applied`.
  - **Same id, different payload:** still a duplicate, and not applied.
  - **Fault injection:** a SQLite trigger makes the payment insert fail mid-transaction. The response is a 500, no event row is left behind, and a redelivery is then applied.
- **Out of order / stale:** `webhooks/ordering.spec.ts` (11 tests).
  - An event older than the subscription's `last_event_at` is recorded as `stale` and changes nothing. A stale `payment.failed` cannot regress `active`.
  - In-order and reversed delivery end in the same state.
  - `last_event_at` never moves backwards, and timestamps are compared as instants, so different time-zone offsets are handled.
  - A late `payment.succeeded` after cancel records the payment but leaves the subscription canceled.

## State-Machine / Lifecycle Coverage

- **Valid transitions:** all 10 rows of the table pass in `state-machine/transitions.spec.ts`. 9 of the 10 are also driven through the API, by creation, billing run, webhooks and cancel. `active → past_due` is exercised only at unit level, because no in-scope flow gives an active subscription an unpaid invoice (that would need renewals).
- **Invalid transitions:**
  - At unit level, all 10 pairs missing from the table throw `IllegalTransitionError`.
  - Through the API: `canceled → active` (a late success webhook), `canceled → canceled` (409), and `active → past_due` from a stale or settled-invoice failure.
  - Invariants 2 and 7 re-check the audit log after every test.
- **Confidence:** status can only change through `applyTransition`, so any code path that tries an illegal move fails loudly, and every scenario doubles as an audit-log consistency test.

## Test Architecture

- `tests/support/context.ts` – `createTestContext()` provides a fresh seeded `:memory:` database, mock provider, fake clock, app, typed API client and webhook simulator. Nothing is shared between tests, so no clean-up code is needed.
- `tests/support/clients/SubscriptionApiClient.ts` – typed methods; Supertest stays hidden behind it.
- `tests/support/mocks/` – `MockPaymentProvider`, `FakeClock`, and `WebhookSimulator`, which signs with its own HMAC code: correctly, with a wrong secret, unsigned or tampered.
- `tests/support/builders/` – request, customer and webhook builders with valid defaults.
- `tests/support/assertions/` – `DbInspector` and `assertInvariants`.
- `tests/specs/` – grouped by area: `state-machine`, `domain`, `persistence`, `support`, `api`, `billing`, `webhooks`, `invariants`. The test harness has its own tests (`support/`, 36 tests).

## Validation

| Command | Result |
|---|---|
| `npm ci` | clean install from `package-lock.json` |
| `npm test` | 18 files, 221 tests passed |
| `npm run lint` | ESLint (recommended JavaScript and typescript-eslint rules), 0 problems |
| `npm run typecheck` | `tsc --noEmit`, strict mode, 0 errors |

I also ran all four from a fresh `git archive` export of the branch, to check the README instructions.

## Known Limitations / Next Steps

- **Pins:** better-sqlite3 is pinned to 12.11.1 (every 13.x release crashes Node 22.9 on Apple Silicon), and TypeScript to 6.0.3 (typescript-eslint doesn't support TypeScript 7 yet).
- **Creation ordering:** creation charges the provider before writing anything. A crash between the charge and the write would lose the record; the billing run already writes a pending invoice first.
- **Cancel during billing:** if a trial is canceled while its trial-end charge is in flight, the run returns a 500. The mock resolves instantly, so no test covers that timing.
- **Webhook amount:** the amount in a webhook is not compared with the invoice amount.
- **Not covered:** plan changes, renewals and retries are out of scope, so `active → past_due` can't be reached through the API.
- **Concurrency:** it is tested only within a single process. better-sqlite3 is synchronous, so this doesn't show multi-process safety.
- **Next steps:** reconcile pending invoices instead of waiting for webhooks; test against a file-based database or Postgres; add contract tests against the provider's real webhook schema.

## Responsible AI Usage
- **Did you use AI tools?** Yes. I used Claude (chat) for planning and the first draft of STRATEGY.md, and Claude Code in VS Code for the implementation.
- **Where did they help?** Drafting the strategy, scaffolding the project, and writing the code and tests one step at a time from STRATEGY.md: a failing test first, then the code to make it pass. A project `CLAUDE.md` set the rules: follow STRATEGY.md, test first, one step at a time, ask before adding packages.
- **What did you personally verify or correct?**
  - I set the domain assumptions, such as a timeout leaving the subscription `past_due` and a separate billing run at trial end.
  - I reviewed each step's diff and test run before moving to the next.
  - After the first few steps, I asked for the code to be simplified and added "keep code simple" rules to CLAUDE.md.
  - I chose to pin TypeScript 6.0.3 so ESLint would work.
  - I checked the clean-install run (`git archive` export, `npm ci`, test, lint, typecheck) that Claude Code performed.

## Author Checklist
- [x] Linting passes
- [x] Type check passes (`npm run typecheck` → `tsc --noEmit`)
- [x] Test suite passes (221/221)
- [x] Schema/setup validation passes (`persistence/schema.spec.ts`, clean `npm ci` run)
- [x] Every listed lifecycle transition is exercised by at least one test (all 10 at unit level; 9 through the API; see above)
- [x] At least two invalid transitions are proven impossible
- [x] Webhook idempotency (duplicate `event_id`) is tested
- [x] README was tested from a clean setup
