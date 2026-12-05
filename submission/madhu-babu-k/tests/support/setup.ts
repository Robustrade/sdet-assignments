import { afterEach } from 'vitest';
import { assertInvariants } from './assertions/invariants';
import { takeCreatedContexts } from './context';

// Every scenario is also an invariant test (STRATEGY.md 9).
afterEach(async () => {
  for (const ctx of takeCreatedContexts()) await assertInvariants(ctx);
});
