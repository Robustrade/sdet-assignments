# Rules for this project

- STRATEGY.md is the spec. Follow its assumptions, transition table, API contracts and table design. If something must change, update STRATEGY.md in the same step and tell me.
- Work in small steps. Do only the step I ask for, then stop.
- Test-first for every step: write the failing test, run it and show it failing, add the minimum code to pass, run `npm test` and show it passing, then refactor if needed.
- TypeScript strict. Vitest, Supertest, Express, better-sqlite3 (in-memory, a fresh DB per test).
- Service code goes in src/, test code in tests/support/ and tests/specs/ as laid out in STRATEGY.md section 9.
- Only use the patterns listed in STRATEGY.md section 8. Do not add or name patterns that aren't really in the code.
- Tests check the database with tests/support/assertions/DbInspector (its own SQL), never with the service's repositories.
- The payment provider is only reached through the PaymentProvider interface. Tests use MockPaymentProvider.
- Don't add new dependencies without asking me.
- At the end of each step, reply in 3 lines max: what was added, test count, and the suggested git commit message. Do not commit.
