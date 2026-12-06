# Subscription & Billing Service — SDET Submission (Satyabrata)

> **Current stage: approach / design.** This first PR contains the test strategy only, as requested before implementation.
> The service fixture and test suite will follow on this same branch (`solution/satyabrata`).

## Start here

- **[docs/TEST_STRATEGY.md](./docs/TEST_STRATEGY.md)** covers my understanding of the problem and the system-under-test approach (hybrid fixture). It also lists the test levels, design patterns, API contracts, the persistence model, invariants, the webhook/idempotency strategy, retries and partial failures, the planned architecture, the coverage matrix and known limitations.

## Planned stack

TypeScript · Node 20+ · Vitest · Supertest · Express · better-sqlite3 (in-memory) · zod

## How to run

_Coming with the implementation._ The planned commands, run from this folder, are:

```bash
npm install
npm test            # full suite
npm run typecheck   # tsc --noEmit
npm run lint
```
