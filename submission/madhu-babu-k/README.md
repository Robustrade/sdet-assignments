# Subscription & Billing Service – SDET Submission

A small TypeScript/Express service with a real in-memory SQLite database and a mocked payment provider, plus the test suite that verifies it. The **[test strategy](STRATEGY.md)** was written first and is the spec; start there.

## Requirements

| Tool | Version | Notes |
|---|---|---|
| Node.js | **22.x** (developed and tested on 22.9.0) | better-sqlite3 12.11.1 supports Node 20–26 |
| npm | 10.x | comes with Node 22 |

No database server, Docker or network access is needed. Each test builds its own in-memory SQLite database.

### Pinned versions, and why

- **better-sqlite3 is pinned to `12.11.1`.** Every 13.x release (13.1.1, 13.2.0) crashed Node 22.9.0 on Apple Silicon with a segmentation fault (exit 139) as soon as a database was opened. 12.11.1 loads cleanly. Leave the pin in place unless you have checked a newer release on your platform.
- **TypeScript is pinned to `6.0.3`.** typescript-eslint 8.74.0 supports TypeScript up to 6.0, not the TypeScript 7 native compiler.

## Setup

```bash
cd submission/madhu-babu-k
npm ci
```

## Run

| Command | What it does |
|---|---|
| `npm test` | Runs the whole suite once (Vitest) |
| `npm run test:watch` | Re-runs tests on file changes |
| `npm run typecheck` | `tsc --noEmit` over `src/` and `tests/` (strict mode) |
| `npm run lint` | ESLint with the recommended JavaScript and typescript-eslint rules |

Run a single area: `npx vitest run tests/specs/webhooks`.

Expected result: 18 test files, 221 tests, all passing in about a second. After every test, an `afterEach` hook also checks the 7 global invariants (STRATEGY.md section 9) on the database that test used.

## Where things are

```
STRATEGY.md                 test strategy, assumptions, API contract, invariants
src/
  domain/                   plan catalog, subscription state machine (transition table)
  db/                       schema.sql, createDb(), seed data
  payment/                  PaymentProvider interface (the only way to reach the provider)
  repositories/             all SQL; status changes go through applyTransition + audit log
  services/                 subscription, billing run, webhook handling
  http/                     Express routes, request validation, error shape
  webhooks/                 HMAC signature check, payload validation
tests/
  support/                  test harness: builders, API client, MockPaymentProvider,
                            FakeClock, WebhookSimulator, DbInspector, invariants
  specs/                    state-machine, domain, persistence, support, api,
                            billing, webhooks, invariants
```

Tests assert on the database through `DbInspector`, which runs its own read-only SQL and never calls the service's repositories. A bug in a repository therefore can't hide behind a matching bug in an assertion.
