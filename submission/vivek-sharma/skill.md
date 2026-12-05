# SKILL.md — Approach for the Subscription & Billing SDET Assignment

Source of truth: `SDET_ASSIGNMENT.md`, `README.md`, `pull_request_template_sdet.md`.
This file maps every requirement to a concrete plan. Tick items off as they are done.

---

## 0. Submission Mechanics (README)

- [ ] Fork done (`vivekhashter/sdet-assignments`), `upstream` = Robustrade
- [ ] Branch: `solution/vivek-sharma` (format `solution/<your-name>`)
- [ ] All code under `submission/<your-name>/`
- [ ] PR to `Robustrade/sdet-assignments` `main`, description filled from `pull_request_template_sdet.md`
- [ ] TypeScript (plain JS only with a strong reason)
- [ ] Time budget: 3-5 hours. Depth over breadth.

---

## 1. Decisions

| Topic | Decision | Why |
|---|---|---|
| SUT approach | **Option 2/3 (hybrid)**: minimal in-process Express service fixture + test doubles | No service is provided; keeps focus on test engineering |
| Language | TypeScript (strict) | Required |
| Runner | Vitest (or Jest) | Fast, `vi.fn()` built in |
| HTTP | Supertest against the Express app (no network port) | Real HTTP semantics, deterministic |
| Persistence | `better-sqlite3` in-memory (fresh DB per test) | Real SQL, queryable, zero setup, isolation |
| Provider | `PaymentProvider` interface, injected | Mock success / decline / timeout |
| Clock | Injectable `Clock` | Trial end and retries without sleeping |
| Signature | HMAC-SHA256 over raw body, shared secret | Per the spec header `X-Provider-Signature` |

Non-goals (do not build): UI, real provider, perf tests, dashboards, proration/tax/multi-currency.

---

## 2. Documentation-First (write BEFORE substantial code)

Create `submission/<name>/docs/TEST_STRATEGY.md` containing:

- [ ] Assumptions about the SUT (states, plans, retry count, signature scheme, response codes)
- [ ] Scope: in / out
- [ ] Test levels: API, state-machine, DB, mock-integration, E2E
- [ ] Real vs mocked table (real: Express app, state machine, SQLite, signature verification; mocked: payment provider, clock, notifier)
- [ ] Design patterns and where they live
- [ ] API contracts (endpoints, status codes, payload shapes)
- [ ] DB entities and invariants checked
- [ ] Webhook / idempotency strategy
- [ ] Seeding, cleanup, and stale-data avoidance
- [ ] Known limitations

---

## 3. Assumed Contracts (document these)

**Plans** (config-driven): `basic` (e.g. 1900, 0-day trial, charged immediately) and `pro` (e.g. 4900, 14-day trial).

**Endpoints**

| Method | Path | Success | Failures |
|---|---|---|---|
| POST | `/subscriptions` | 201 | 400 missing/invalid fields, 422 unknown plan, 404 unknown customer, 402 on decline, 504 on provider timeout |
| GET | `/subscriptions/{id}` | 200 | 404 |
| POST | `/subscriptions/{id}/cancel` | 200 | 404, 409 if already canceled |
| POST | `/webhooks/payment-provider` | 200 (including duplicate no-op) | 401 bad/missing signature, 400 malformed payload, 404/ignored unknown subscription |

Optional "plan changes" (listed under API level): `POST /subscriptions/{id}/change-plan`. Include a small version only if time allows, and mark it in the limitations.

**Webhook payload**: `event_id, type, subscription_id, invoice_id, amount, currency`. Types: `payment.succeeded`, `payment.failed`, `payment.refunded`.

**Lifecycle (transition table)**

```text
trialing -> active      (trial ends, first charge succeeds)
trialing -> past_due    (trial ends, first charge fails)
active   -> past_due    (recurring charge fails)
past_due -> active      (retry succeeds)
past_due -> canceled    (retries exhausted)
active   -> canceled    (API cancel)
trialing -> canceled    (API cancel)
```

Everything else is invalid and rejected or ignored (never silently accepted).

**Tables**: `customers`, `plans`, `subscriptions`, `invoices`, `webhook_events` (unique `event_id`), `subscription_events` (audit log).

---

## 4. Required Design Patterns (only if actually present in code)

| Pattern | Where | Problem solved |
|---|---|---|
| **State machine** (explicit transition table, `SubscriptionStateMachine.next()`) | `src/stateMachine.ts` | Only one place derives status; illegal transitions are structurally unreachable |
| **Builder** | `tests/framework/builders.ts` (`SubscriptionRequestBuilder`, `WebhookEventBuilder`, `CustomerBuilder`) | Scenarios read as intent, no repeated literals |
| **Adapter / DI seam** around provider | `src/ports.ts` (`PaymentProvider`, `Clock`, `Notifier`), `MockPaymentProvider` in `tests/framework/doubles.ts` | Swap real call for configurable fake |
| **Repository** (extra pattern) | `tests/framework/repositories.ts` | No raw SQL inline in tests |
| **Strategy for plan rules** | `src/plans.ts` | Pricing/trial rules not scattered as branches |
| **Factory** | `createApp(deps)`, `TestEnvironment.create()` | Build app + deps per test |

Rule: do not name a pattern in the PR unless it is in the code.

---

## 5. Project Structure (consolidated: one module per framework layer)

```text
submission/<name>/
├── package.json, tsconfig.json, vitest.config.ts, eslint.config.mjs
├── README.md, docs/TEST_STRATEGY.md, scripts/validate-schema.ts
├── src/                          # minimal SUT fixture
│   ├── app.ts                    # createApp(deps)
│   ├── stateMachine.ts           # transition table
│   ├── ports.ts                  # PaymentProvider / Clock / Notifier
│   ├── plans.ts                  # plan rules
│   ├── signature.ts              # HMAC
│   └── db/                       # schema.sql, connection
└── tests/
    ├── framework/
    │   ├── TestEnvironment.ts    # fixtures + useTestEnvironment()
    │   ├── ApiClient.ts          # typed HTTP client
    │   ├── doubles.ts            # MockPaymentProvider, FakeClock, SpyNotifier
    │   ├── WebhookSimulator.ts   # signed/forged/tampered/malformed
    │   ├── builders.ts
    │   ├── repositories.ts
    │   └── assertions.ts         # Api / Provider / Db / Invariant
    └── specs/
        ├── unit.spec.ts                 # state machine, signature, framework sanity
        ├── api.spec.ts                  # A, B, plan change
        ├── lifecycle.int.spec.ts        # E valid + invalid transitions
        ├── webhook-delivery.spec.ts     # request handling, D idempotency, ordering, bonus concurrency
        ├── provider.spec.ts             # C, F
        └── persistence-e2e.int.spec.ts  # G, invariants, E2E
```

Maps to the six architecture layers: fixtures, API client, mock provider/webhook simulator, assertions, scenarios, builders.

---

## 6. Coverage Matrix

### 6.1 Functional expectations A-G

| ID | Scenarios |
|---|---|
| **A Creation/Activation** | `basic` created in correct initial state; `pro` created `trialing` with correct trial end; provider called with right amount/customer/payment method; API response == DB row |
| **B Validation failures** | unknown plan; missing fields; invalid/unknown customer; invalid payment method; cancel already-canceled. Each asserts API code, **no** subscription/invoice rows, **0** provider calls |
| **C Payment failure** | decline via mock -> `past_due`; `payment.failed` webhook -> `past_due` (not active/canceled); no success invoice; failure recorded in invoice + audit log |
| **D Idempotency (mandatory)** | same `event_id` twice -> one transition; one invoice/payment row; duplicate recorded as no-op in `webhook_events`; side effect (notifier) fired once; provider not called on replay |
| **E State-machine invariants (mandatory)** | all 7 valid transitions each have a test; invalid: `canceled -> active` via stray `payment.succeeded`, `canceled -> past_due` via `payment.failed`, `active -> trialing`; `payment.failed` after `payment.succeeded` for the same invoice does not regress active |
| **F Provider interaction** | exactly 1 call per real billing attempt; 0 calls for rejected creation / replayed webhook / cancel; assert args (amount, customer, payment method, idempotency key/reference), not just `toHaveBeenCalled` |
| **G Persistence/auditability** | subscription, invoice, event rows match API at each stage; timestamps coherent (created <= updated, event order); no contradictory records (e.g. `active` with only `failed` invoice) |

### 6.2 Required test categories

1. API contract and validation (success, validation failures, webhook signature valid/invalid/missing, malformed payload)
2. State machine (all valid + >= 2 invalid, driven by both API and webhooks)
3. DB verification (subscriptions / invoices / webhook_events, no duplicate side effects)
4. Mock provider / webhook interaction (call count, args, success / decline / timeout)
5. End-to-end (API/webhook -> service -> DB -> provider)

### 6.3 Required invariants (each gets an explicit assertion helper)

- [ ] never `active` without >= 1 successful persisted payment record
- [ ] `canceled` never transitions again, regardless of webhooks
- [ ] duplicate webhook never produces duplicate invoices, payments, or provider charges
- [ ] provider called at most once per genuine billing attempt
- [ ] persisted state always equals API-visible state
- [ ] plan price/trial rules consistent between creation and billing
- [ ] (extra) every state change has exactly one audit event

### 6.4 Reliability classes (must be explicitly covered)

| Class | Tests |
|---|---|
| Duplicate/redelivered webhooks | idempotency spec |
| Out-of-order delivery | failed-after-succeeded; refund/succeeded before subscription state ready; stale events ignored by rule, recorded |
| Provider timeouts and declines | mock `timeout` / `decline` on create and on retry; no phantom `active` |
| Forged/invalid signatures | wrong secret, missing header, tampered body, signature over re-serialized body; 401 and no DB writes |
| Invalid transitions | invalid-transitions spec |
| Subscription/invoice mismatches | invariant checker run after every scenario |

**Bonus (only after all mandatory):** parallel webhooks for the same subscription (`Promise.all`), assert a single transition and a single invoice.

### 6.5 Mock provider outcomes

`MockPaymentProvider` configurable: `succeed()`, `decline(reason)`, `timeout()`, `sequence([...])`. Records `calls[]` with args; helpers `callCount()`, `lastCall()`, `reset()`. Webhook simulator: `signed(payload)`, `unsigned(payload)`, `badSignature(payload)`, `malformed()`.

---

## 7. Test Isolation and Stale-Data Avoidance

- Fresh in-memory SQLite DB per test (`beforeEach` builds `TestEnvironment`, `afterEach` closes)
- Seed only via builders/fixtures; unique IDs per test
- Fake clock reset per test
- Mock provider reset per test
- Assert **absence** (row counts) and not just presence
- No shared mutable state between specs; specs are order-independent

---

## 8. Red -> Blue -> Green Workflow (per feature slice)

1. **Red**: write failing spec (e.g. duplicate `event_id` creates one invoice)
2. **Blue**: minimum SUT/fixture code to pass
3. **Green**: refactor (extract builders, assertions, repository helpers) with tests green

Suggested slice order and commits (visible discipline in git history):

1. Scaffold + strategy doc
2. State machine + transition tests (valid, then invalid)
3. Subscription creation + provider mock + creation/validation tests
4. Webhook endpoint: signature + malformed handling
5. Webhook business logic: success/failure transitions
6. Idempotency + out-of-order
7. Cancellation + irreversibility
8. Persistence/audit coherence + invariant checker
9. E2E flows
10. Bonus concurrency, lint/type cleanup, README, PR text

---

## 9. Validation Commands (documented in README, run before PR)

```bash
npm ci
npm run lint
npm run build        # tsc --noEmit
npm test
npm run validate-schema   # applies schema.sql to a fresh DB and checks tables/constraints
```

Also verify README steps from a clean clone.

---

## 10. PR Description Checklist (from the template and assignment)

- [ ] Summary
- [ ] Test strategy: levels, in/out of scope, real vs mocked and why
- [ ] OOP/design patterns: which, file/class, problem solved, provider seam
- [ ] API validation approach (incl. webhook signature/malformed handled separately from business logic)
- [ ] DB validation approach: entities, invariants, checked at each lifecycle stage
- [ ] Mock provider and webhook validation: call count/args, idempotency proof, out-of-order handling
- [ ] State-machine coverage: valid transitions tested, invalid proven impossible, confidence
- [ ] Test architecture and maintainability
- [ ] Validation commands run
- [ ] Known limitations / next steps
- [ ] Responsible AI usage: candid (what AI helped with, what I verified/corrected)
- [ ] Author checklist: lint, type check, tests, schema validation, all transitions covered, >= 2 invalid transitions, idempotency tested, README tested clean

---

## 11. Risks and Tradeoffs to Document

- SUT is a fixture I wrote, so tests prove the *design*, not a real service
- Provider mocked at the interface level; no real HTTP/nock layer
- In-memory SQLite does not catch engine-specific behavior
- Concurrency is bonus; SQLite single-writer semantics may mask races
- Plan change and proration kept minimal or out of scope
- Retry scheduling driven by fake clock, not a real scheduler

---

## 12. Definition of Done

- All mandatory categories (D, E) plus A, B, C, F, G covered
- Every one of the 7 transitions has >= 1 test; >= 2 invalid transitions proven
- Duplicate `event_id` proven with DB + provider + side-effect assertions
- Each pattern named in the PR exists in code
- Docs written first and kept in sync
- Lint, build, and tests pass from a clean setup
