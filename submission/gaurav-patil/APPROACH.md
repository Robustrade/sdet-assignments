There's no backend in the repo, so I'm building a small HTTP fixture in TypeScript

with an in-memory store (Option 2) and spending most of my time on the tests.



Plans I'll model:

\- basic: 7-day trial, starts in trialing (no charge on POST /subscriptions)

\- pro: no trial, charges 4900 USD right away and starts active



What's real vs fake:

\- Real: Express routes, HMAC check on raw body, transition table, in-memory tables

\- Fake: payment provider behind an interface (can succeed, decline, or time out)



Patterns I actually need:

\- Transition map for subscription status so random code can't overwrite it

\- PaymentProvider interface for the fake

\- Builders for subscriptions and signed webhooks

\- Repository wrapper over the store so tests don't poke raw arrays/maps



Tables I'll check after transitions, not just on create:

\- subscriptions

\- invoices

\- webhook\_events (keeping duplicate event\_id deliveries too)

\- subscription\_events (audit trail)



Skipping on purpose for 3-5h:

\- proration, taxes, multi-currency

\- parallel webhook races (only if time is left)



Question I had while reading:

\- payment.refunded is mentioned, though the diagram doesn't draw an edge for it.

&#x20; I'll record the refund event without silently flipping status.

